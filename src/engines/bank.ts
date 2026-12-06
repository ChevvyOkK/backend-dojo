// A small, faithful model of concurrent money transfers in an InnoDB-like database.
//
// What is modelled:
// - Rows with a committed value and at most one uncommitted write (only the X-lock holder can write).
// - Exclusive row locks held until COMMIT/ROLLBACK. UPDATE and SELECT ... FOR UPDATE take them.
// - Plain SELECT is a non-locking read of the latest committed value (no dirty reads).
// - A lock request on a row held by another transaction blocks; the wait-for graph is checked on every
//   block and a cycle is a deadlock: the requesting transaction is rolled back (InnoDB error 1213).
// - UPDATE evaluates its WHERE on the latest committed value (a "current read"), so a conditional
//   UPDATE ... AND bal >= ? sees the other transaction's committed debit.
//
// What is not modelled: shared locks, gap locks, MVCC snapshots (see isolation.ts for those).

export type AccId = 'A' | 'B';
export const ACC_ROW_ID: Record<AccId, number> = { A: 1, B: 2 };

export type Strategy = 'naive' | 'conditional' | 'forUpdate' | 'forUpdateSorted';

export const STRATEGIES: { id: Strategy; title: string; short: string }[] = [
  { id: 'naive', title: 'Без блокировок: SELECT, проверка в коде, UPDATE', short: 'наивно' },
  { id: 'conditional', title: 'Условный UPDATE ... AND bal >= ? без предварительной блокировки', short: 'условный UPDATE' },
  { id: 'forUpdate', title: 'SELECT ... FOR UPDATE: сначала отправитель, потом получатель', short: 'FOR UPDATE (from→to)' },
  { id: 'forUpdateSorted', title: 'SELECT ... WHERE id IN (..) ORDER BY id FOR UPDATE + условный UPDATE', short: 'FOR UPDATE по возрастанию id' },
];

export interface Transfer { from: AccId; to: AccId; amount: number }

export type Op =
  | { k: 'begin' }
  | { k: 'select'; acc: AccId; into: string }
  | { k: 'lock'; acc: AccId; sql: string }
  | { k: 'check'; local: string; amount: number }
  | { k: 'updateAbs'; acc: AccId; local: string; delta: number }
  | { k: 'updateCond'; acc: AccId; amount: number }
  | { k: 'updateRel'; acc: AccId; delta: number }
  | { k: 'ledger' }
  | { k: 'commit' };

export function opSql(op: Op, t: Transfer): string {
  const id = (a: AccId) => ACC_ROW_ID[a];
  switch (op.k) {
    case 'begin': return 'BEGIN';
    case 'select': return `SELECT bal FROM accounts WHERE id = ${id(op.acc)}  -- → ${op.into}`;
    case 'lock': return op.sql;
    case 'check': return `if (${op.local} < ${op.amount}) ROLLBACK  -- проверка в коде приложения`;
    case 'updateAbs': return `UPDATE accounts SET bal = ${op.local} ${op.delta < 0 ? '-' : '+'} ${Math.abs(op.delta)} WHERE id = ${id(op.acc)}`;
    case 'updateCond': return `UPDATE accounts SET bal = bal - ${op.amount} WHERE id = ${id(op.acc)} AND bal >= ${op.amount}`;
    case 'updateRel': return `UPDATE accounts SET bal = bal + ${op.delta} WHERE id = ${id(op.acc)}`;
    case 'ledger': return `INSERT INTO ledger VALUES (${id(t.from)}, -${t.amount}), (${id(t.to)}, +${t.amount})`;
    case 'commit': return 'COMMIT';
  }
}

export function buildProgram(strategy: Strategy, t: Transfer): Op[] {
  const fromLocal = `bal_${t.from}`;
  const toLocal = `bal_${t.to}`;
  switch (strategy) {
    case 'naive':
      return [
        { k: 'begin' },
        { k: 'select', acc: t.from, into: fromLocal },
        { k: 'select', acc: t.to, into: toLocal },
        { k: 'check', local: fromLocal, amount: t.amount },
        { k: 'updateAbs', acc: t.from, local: fromLocal, delta: -t.amount },
        { k: 'updateAbs', acc: t.to, local: toLocal, delta: t.amount },
        { k: 'ledger' },
        { k: 'commit' },
      ];
    case 'conditional':
      return [
        { k: 'begin' },
        { k: 'updateCond', acc: t.from, amount: t.amount },
        { k: 'updateRel', acc: t.to, delta: t.amount },
        { k: 'ledger' },
        { k: 'commit' },
      ];
    case 'forUpdate':
      return [
        { k: 'begin' },
        { k: 'lock', acc: t.from, sql: `SELECT id FROM accounts WHERE id = ${ACC_ROW_ID[t.from]} FOR UPDATE  -- отправитель` },
        { k: 'lock', acc: t.to, sql: `SELECT id FROM accounts WHERE id = ${ACC_ROW_ID[t.to]} FOR UPDATE  -- получатель` },
        { k: 'updateCond', acc: t.from, amount: t.amount },
        { k: 'updateRel', acc: t.to, delta: t.amount },
        { k: 'ledger' },
        { k: 'commit' },
      ];
    case 'forUpdateSorted': {
      const sorted = [t.from, t.to].sort((a, b) => ACC_ROW_ID[a] - ACC_ROW_ID[b]);
      const ids = sorted.map((a) => ACC_ROW_ID[a]).join(', ');
      return [
        { k: 'begin' },
        { k: 'lock', acc: sorted[0], sql: `SELECT id FROM accounts WHERE id IN (${ids}) ORDER BY id FOR UPDATE  -- строка id=${ACC_ROW_ID[sorted[0]]}` },
        { k: 'lock', acc: sorted[1], sql: `  … тот же SELECT берёт следующую строку  -- строка id=${ACC_ROW_ID[sorted[1]]}` },
        { k: 'updateCond', acc: t.from, amount: t.amount },
        { k: 'updateRel', acc: t.to, delta: t.amount },
        { k: 'ledger' },
        { k: 'commit' },
      ];
    }
  }
}

export type TxStatus = 'idle' | 'running' | 'blocked' | 'committed' | 'rolledback';

export interface TxState {
  name: string;
  transfer: Transfer;
  program: Op[];
  pc: number;
  status: TxStatus;
  locals: Record<string, number>;
  waitingFor: AccId | null;
  pendingLedger: { acc: AccId; delta: number }[];
  reason?: string;
}

export interface Row { committed: number; pending: { tx: number; value: number } | null; lock: number | null }

export interface LogEntry { tx: number; text: string; kind: 'sql' | 'result' | 'block' | 'error' | 'info' }

export interface BankState {
  rows: Record<AccId, Row>;
  initial: Record<AccId, number>;
  txs: TxState[];
  ledger: { acc: AccId; delta: number; tx: number }[];
  log: LogEntry[];
  deadlocks: number;
  /** Wait-for edges of the last detected deadlock, for drawing the cycle. */
  lastCycle: number[] | null;
}

export function createBank(initial: Record<AccId, number>, transfers: Transfer[], strategy: Strategy): BankState {
  return {
    rows: {
      A: { committed: initial.A, pending: null, lock: null },
      B: { committed: initial.B, pending: null, lock: null },
    },
    initial: { ...initial },
    txs: transfers.map((t, i) => ({
      name: `T${i + 1}`,
      transfer: t,
      program: buildProgram(strategy, t),
      pc: 0,
      status: 'idle',
      locals: {},
      waitingFor: null,
      pendingLedger: [],
    })),
    ledger: [],
    log: [],
    deadlocks: 0,
    lastCycle: null,
  };
}

export function isFinished(tx: TxState): boolean {
  return tx.status === 'committed' || tx.status === 'rolledback';
}

export function canStep(s: BankState, i: number): boolean {
  const tx = s.txs[i];
  if (isFinished(tx)) return false;
  if (tx.status === 'blocked') return s.rows[tx.waitingFor!].lock === null || s.rows[tx.waitingFor!].lock === i;
  return true;
}

/** Value as seen by transaction i: its own uncommitted write, otherwise the latest committed value. */
function currentValue(s: BankState, acc: AccId, i: number): number {
  const r = s.rows[acc];
  return r.pending && r.pending.tx === i ? r.pending.value : r.committed;
}

/** Returns the cycle (list of tx indices) if waiting creates one. */
export function findCycle(s: BankState, start: number): number[] | null {
  const path: number[] = [start];
  const seen = new Set<number>([start]);
  let cur = start;
  for (;;) {
    const tx = s.txs[cur];
    if (tx.status !== 'blocked' || !tx.waitingFor) return null;
    const holder = s.rows[tx.waitingFor].lock;
    if (holder === null || holder === cur) return null;
    if (holder === start) return path;
    if (seen.has(holder)) return null;
    seen.add(holder);
    path.push(holder);
    cur = holder;
  }
}

function release(s: BankState, i: number, commit: boolean) {
  for (const acc of ['A', 'B'] as AccId[]) {
    const r = s.rows[acc];
    if (r.pending?.tx === i) {
      if (commit) r.committed = r.pending.value;
      r.pending = null;
    }
    if (r.lock === i) r.lock = null;
  }
  const tx = s.txs[i];
  if (commit) for (const l of tx.pendingLedger) s.ledger.push({ ...l, tx: i });
  tx.pendingLedger = [];
  // Waiters become runnable; they retry their statement on their next step.
}

function rollback(s: BankState, i: number, reason: string, kind: LogEntry['kind'] = 'error') {
  release(s, i, false);
  const tx = s.txs[i];
  tx.status = 'rolledback';
  tx.waitingFor = null;
  tx.reason = reason;
  s.log.push({ tx: i, text: reason, kind });
}

/** Tries to take the X lock. Returns false if the transaction blocked (or was killed by deadlock detection). */
function acquire(s: BankState, i: number, acc: AccId): boolean {
  const r = s.rows[acc];
  if (r.lock === null || r.lock === i) {
    r.lock = i;
    return true;
  }
  const tx = s.txs[i];
  tx.status = 'blocked';
  tx.waitingFor = acc;
  s.log.push({ tx: i, text: `ждёт блокировку строки id=${ACC_ROW_ID[acc]} (держит ${s.txs[r.lock].name})`, kind: 'block' });
  const cycle = findCycle(s, i);
  if (cycle) {
    s.deadlocks++;
    s.lastCycle = cycle;
    rollback(s, i, 'ERROR 1213: Deadlock found when trying to get lock; транзакция откачена', 'error');
  }
  return false;
}

/** Executes the next statement of transaction i. */
export function step(s: BankState, i: number): void {
  const tx = s.txs[i];
  if (!canStep(s, i)) return;
  const op = tx.program[tx.pc];
  if (tx.status === 'idle' || tx.status === 'blocked') tx.status = 'running';
  tx.waitingFor = null;
  const sql = opSql(op, tx.transfer);
  const logSql = () => s.log.push({ tx: i, text: sql, kind: 'sql' });
  switch (op.k) {
    case 'begin':
      logSql();
      break;
    case 'select': {
      logSql();
      // Non-locking read: latest committed value (or our own write).
      const v = currentValue(s, op.acc, i);
      tx.locals[op.into] = v;
      s.log.push({ tx: i, text: `${op.into} = ${v}`, kind: 'result' });
      break;
    }
    case 'lock':
      if (!acquire(s, i, op.acc)) return;
      logSql();
      s.log.push({ tx: i, text: `строка id=${ACC_ROW_ID[op.acc]} заблокирована (X)`, kind: 'result' });
      break;
    case 'check': {
      logSql();
      if (tx.locals[op.local] < op.amount) {
        tx.pc++;
        rollback(s, i, `недостаточно средств (${op.local} = ${tx.locals[op.local]}): ROLLBACK`, 'info');
        return;
      }
      s.log.push({ tx: i, text: `${op.local} = ${tx.locals[op.local]} ≥ ${op.amount}: проверка пройдена`, kind: 'result' });
      break;
    }
    case 'updateAbs': {
      if (!acquire(s, i, op.acc)) return;
      logSql();
      const v = tx.locals[op.local] + op.delta;
      s.rows[op.acc].pending = { tx: i, value: v };
      tx.pendingLedger.push({ acc: op.acc, delta: op.delta });
      s.log.push({ tx: i, text: `bal(id=${ACC_ROW_ID[op.acc]}) := ${v}  (значение из устаревшего чтения)`, kind: 'result' });
      break;
    }
    case 'updateCond': {
      if (!acquire(s, i, op.acc)) return;
      logSql();
      const cur = currentValue(s, op.acc, i);
      if (cur < op.amount) {
        s.log.push({ tx: i, text: `0 rows affected (bal = ${cur})`, kind: 'result' });
        tx.pc++;
        rollback(s, i, 'недостаточно средств: affectedRows = 0 → ROLLBACK', 'info');
        return;
      }
      s.rows[op.acc].pending = { tx: i, value: cur - op.amount };
      tx.pendingLedger.push({ acc: op.acc, delta: -op.amount });
      s.log.push({ tx: i, text: `1 row affected: ${cur} → ${cur - op.amount}`, kind: 'result' });
      break;
    }
    case 'updateRel': {
      if (!acquire(s, i, op.acc)) return;
      logSql();
      const cur = currentValue(s, op.acc, i);
      s.rows[op.acc].pending = { tx: i, value: cur + op.delta };
      tx.pendingLedger.push({ acc: op.acc, delta: op.delta });
      s.log.push({ tx: i, text: `1 row affected: ${cur} → ${cur + op.delta}`, kind: 'result' });
      break;
    }
    case 'ledger':
      logSql();
      break;
    case 'commit':
      logSql();
      tx.pc++;
      release(s, i, true);
      tx.status = 'committed';
      s.log.push({ tx: i, text: 'COMMIT: изменения видны всем, блокировки сняты', kind: 'result' });
      return;
  }
  tx.pc++;
}

export interface Invariants {
  conservation: boolean;
  ledger: boolean;
  nonNegative: boolean;
  noDeadlock: boolean;
}

export function checkInvariants(s: BankState): Invariants {
  const accs: AccId[] = ['A', 'B'];
  const total = accs.reduce((n, a) => n + s.rows[a].committed, 0);
  const initialTotal = accs.reduce((n, a) => n + s.initial[a], 0);
  const ledgerOk = accs.every((a) => s.initial[a] + s.ledger.filter((l) => l.acc === a).reduce((n, l) => n + l.delta, 0) === s.rows[a].committed);
  return {
    conservation: total === initialTotal,
    ledger: ledgerOk,
    nonNegative: accs.every((a) => s.rows[a].committed >= 0),
    noDeadlock: s.deadlocks === 0,
  };
}

export function allDone(s: BankState): boolean {
  return s.txs.every(isFinished);
}

export function dataOk(inv: Invariants): boolean {
  return inv.conservation && inv.ledger && inv.nonNegative;
}

export interface ExploreResult {
  schedules: number;
  violations: number;
  deadlocks: number;
  /** One schedule (sequence of tx indices) that breaks data invariants, if any. */
  badSchedule: number[] | null;
  deadlockSchedule: number[] | null;
}

/**
 * Model checking: explores every interleaving of the transactions' statements (DFS over states) and
 * counts how many complete schedules break the data invariants or hit a deadlock.
 */
export function exploreAll(initial: Record<AccId, number>, transfers: Transfer[], strategy: Strategy, limit = 200000): ExploreResult {
  const res: ExploreResult = { schedules: 0, violations: 0, deadlocks: 0, badSchedule: null, deadlockSchedule: null };
  const root = createBank(initial, transfers, strategy);
  const stack: { s: BankState; path: number[] }[] = [{ s: root, path: [] }];
  while (stack.length && res.schedules < limit) {
    const { s, path } = stack.pop()!;
    const runnable = s.txs.map((_, i) => i).filter((i) => canStep(s, i));
    if (runnable.length === 0) {
      res.schedules++;
      const inv = checkInvariants(s);
      if (!dataOk(inv)) {
        res.violations++;
        res.badSchedule ??= path;
      }
      if (!inv.noDeadlock) {
        res.deadlocks++;
        res.deadlockSchedule ??= path;
      }
      continue;
    }
    for (const i of runnable) {
      const next = cloneBank(s);
      step(next, i);
      stack.push({ s: next, path: [...path, i] });
    }
  }
  return res;
}

export function cloneBank(s: BankState): BankState {
  return {
    rows: { A: { ...s.rows.A, pending: s.rows.A.pending && { ...s.rows.A.pending } }, B: { ...s.rows.B, pending: s.rows.B.pending && { ...s.rows.B.pending } } },
    initial: s.initial,
    txs: s.txs.map((t) => ({ ...t, locals: { ...t.locals }, pendingLedger: [...t.pendingLedger] })),
    ledger: [...s.ledger],
    log: [], // the explorer does not need logs
    deadlocks: s.deadlocks,
    lastCycle: null,
  };
}

/** Plays a fixed schedule; steps on non-runnable transactions are skipped. */
export function runSchedule(initial: Record<AccId, number>, transfers: Transfer[], strategy: Strategy, schedule: number[]): BankState {
  const s = createBank(initial, transfers, strategy);
  for (const i of schedule) if (canStep(s, i)) step(s, i);
  // Finish whatever is left in round-robin order.
  let guard = 0;
  while (!allDone(s) && guard++ < 1000) {
    for (let i = 0; i < s.txs.length; i++) if (canStep(s, i)) step(s, i);
  }
  return s;
}
