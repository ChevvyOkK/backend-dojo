// MVCC sandbox for isolation levels. Rows keep a list of versions; a consistent read sees the newest
// version committed before the transaction's snapshot (plus its own writes).
//
// READ COMMITTED: a new snapshot for every statement.
// REPEATABLE READ: one snapshot, taken at the first statement.
// Writes take a row lock and always act on the newest committed version (a "current read"). The two
// engines differ in what happens when that version is newer than a REPEATABLE READ snapshot:
// - InnoDB (MySQL/MariaDB) just updates it, so read-modify-write in the application can lose an update;
// - PostgreSQL aborts with 40001 "could not serialize access due to concurrent update".
// (Newer MariaDB releases have an innodb_snapshot_isolation switch that behaves like PostgreSQL; the classic
// behaviour of MySQL and MariaDB 11.4, the version used in the portfolio projects, is modelled here.)

export type Level = 'RC' | 'RR';
export type DbEngine = 'innodb' | 'postgres';

export type IsoStmt =
  | { k: 'read'; id: number; into: string }
  | { k: 'count'; minBal: number; into: string }
  | { k: 'writeAbs'; id: number; local: string; add: number }
  | { k: 'writeRel'; id: number; add: number }
  | { k: 'insert'; id: number; bal: number }
  | { k: 'commit' };

export function stmtSql(s: IsoStmt): string {
  switch (s.k) {
    case 'read': return `SELECT bal FROM accounts WHERE id = ${s.id}`;
    case 'count': return `SELECT COUNT(*) FROM accounts WHERE bal > ${s.minBal}`;
    case 'writeAbs': return `UPDATE accounts SET bal = ${s.local} + ${s.add} WHERE id = ${s.id}`;
    case 'writeRel': return `UPDATE accounts SET bal = bal + ${s.add} WHERE id = ${s.id}`;
    case 'insert': return `INSERT INTO accounts VALUES (${s.id}, ${s.bal})`;
    case 'commit': return 'COMMIT';
  }
}

interface Version { value: number; tx: number; commitTs: number | null }

export interface IsoTx {
  name: string;
  script: IsoStmt[];
  pc: number;
  snapshot: number | null;
  status: 'running' | 'blocked' | 'committed' | 'aborted';
  locals: Record<string, number>;
  /** Every value produced by reads, in order (used to detect anomalies). */
  results: { into: string; value: number }[];
}

export interface IsoState {
  level: Level;
  engine: DbEngine;
  clock: number;
  rows: Map<number, Version[]>;
  locks: Map<number, number>;
  txs: IsoTx[];
  log: { tx: number; text: string; kind: 'sql' | 'result' | 'error' | 'block' }[];
}

export function createIso(level: Level, engine: DbEngine, initialRows: Record<number, number>, scripts: IsoStmt[][]): IsoState {
  const rows = new Map<number, Version[]>();
  for (const [id, v] of Object.entries(initialRows)) rows.set(Number(id), [{ value: v, tx: -1, commitTs: 0 }]);
  return {
    level,
    engine,
    clock: 0,
    rows,
    locks: new Map(),
    txs: scripts.map((script, i) => ({ name: `T${i + 1}`, script, pc: 0, snapshot: null, status: 'running', locals: {}, results: [] })),
    log: [],
  };
}

function visible(s: IsoState, txi: number, id: number): number | null {
  const versions = s.rows.get(id);
  if (!versions) return null;
  const tx = s.txs[txi];
  for (let i = versions.length - 1; i >= 0; i--) {
    const v = versions[i];
    if (v.tx === txi && v.commitTs === null) return v.value;
    if (v.commitTs !== null && v.commitTs <= (tx.snapshot ?? s.clock)) return v.value;
  }
  return null;
}

function latestCommitted(s: IsoState, txi: number, id: number): Version | null {
  const versions = s.rows.get(id) ?? [];
  for (let i = versions.length - 1; i >= 0; i--) {
    const v = versions[i];
    if (v.tx === txi && v.commitTs === null) return v;
    if (v.commitTs !== null) return v;
  }
  return null;
}

export function isoCanStep(s: IsoState, i: number): boolean {
  const tx = s.txs[i];
  if (tx.status === 'committed' || tx.status === 'aborted' || tx.pc >= tx.script.length) return false;
  if (tx.status === 'blocked') {
    const st = tx.script[tx.pc];
    const id = 'id' in st ? st.id : -1;
    const holder = s.locks.get(id);
    return holder === undefined || holder === i;
  }
  return true;
}

function takeSnapshot(s: IsoState, tx: IsoTx) {
  if (s.level === 'RC' || tx.snapshot === null) tx.snapshot = s.clock;
}

function abort(s: IsoState, i: number, text: string) {
  const tx = s.txs[i];
  tx.status = 'aborted';
  for (const [id, versions] of s.rows) {
    s.rows.set(id, versions.filter((v) => !(v.tx === i && v.commitTs === null)));
    if (s.rows.get(id)!.length === 0) s.rows.delete(id);
  }
  for (const [id, holder] of [...s.locks]) if (holder === i) s.locks.delete(id);
  s.log.push({ tx: i, text, kind: 'error' });
}

export function isoStep(s: IsoState, i: number): void {
  if (!isoCanStep(s, i)) return;
  const tx = s.txs[i];
  tx.status = 'running';
  const st = tx.script[tx.pc];
  const sql = stmtSql(st);
  switch (st.k) {
    case 'read': {
      takeSnapshot(s, tx);
      const v = visible(s, i, st.id) ?? NaN;
      tx.locals[st.into] = v;
      tx.results.push({ into: st.into, value: v });
      s.log.push({ tx: i, text: sql, kind: 'sql' }, { tx: i, text: `${st.into} = ${v}`, kind: 'result' });
      break;
    }
    case 'count': {
      takeSnapshot(s, tx);
      let n = 0;
      for (const id of s.rows.keys()) {
        const v = visible(s, i, id);
        if (v !== null && v > st.minBal) n++;
      }
      tx.locals[st.into] = n;
      tx.results.push({ into: st.into, value: n });
      s.log.push({ tx: i, text: sql, kind: 'sql' }, { tx: i, text: `${st.into} = ${n}`, kind: 'result' });
      break;
    }
    case 'writeAbs':
    case 'writeRel': {
      // PostgreSQL takes the snapshot at the first statement of any kind.
      if (tx.snapshot === null) takeSnapshot(s, tx);
      else if (s.level === 'RC') takeSnapshot(s, tx);
      const holder = s.locks.get(st.id);
      if (holder !== undefined && holder !== i) {
        tx.status = 'blocked';
        s.log.push({ tx: i, text: `${sql}  — ждёт блокировку строки (держит ${s.txs[holder].name})`, kind: 'block' });
        return;
      }
      const latest = latestCommitted(s, i, st.id);
      if (!latest) {
        s.log.push({ tx: i, text: sql, kind: 'sql' }, { tx: i, text: '0 rows affected', kind: 'result' });
        break;
      }
      if (s.engine === 'postgres' && s.level === 'RR' && latest.tx !== i && latest.commitTs !== null && latest.commitTs > (tx.snapshot ?? 0)) {
        s.log.push({ tx: i, text: sql, kind: 'sql' });
        abort(s, i, 'ERROR 40001: could not serialize access due to concurrent update → транзакцию нужно повторить');
        return;
      }
      s.locks.set(st.id, i);
      const value = st.k === 'writeAbs' ? tx.locals[st.local] + st.add : latest.value + st.add;
      const versions = s.rows.get(st.id)!;
      const own = versions.find((v) => v.tx === i && v.commitTs === null);
      if (own) own.value = value;
      else versions.push({ value, tx: i, commitTs: null });
      s.log.push({ tx: i, text: sql, kind: 'sql' }, { tx: i, text: `bal(id=${st.id}) := ${value}`, kind: 'result' });
      break;
    }
    case 'insert': {
      if (tx.snapshot === null || s.level === 'RC') takeSnapshot(s, tx);
      s.rows.set(st.id, [...(s.rows.get(st.id) ?? []), { value: st.bal, tx: i, commitTs: null }]);
      s.locks.set(st.id, i);
      s.log.push({ tx: i, text: sql, kind: 'sql' }, { tx: i, text: '1 row inserted (не видна другим до COMMIT)', kind: 'result' });
      break;
    }
    case 'commit': {
      s.clock++;
      for (const versions of s.rows.values()) for (const v of versions) if (v.tx === i && v.commitTs === null) v.commitTs = s.clock;
      for (const [id, holder] of [...s.locks]) if (holder === i) s.locks.delete(id);
      tx.status = 'committed';
      s.log.push({ tx: i, text: 'COMMIT', kind: 'sql' });
      break;
    }
  }
  tx.pc++;
  if (tx.pc >= tx.script.length && tx.status === 'running') tx.status = 'committed';
}

export function committedValue(s: IsoState, id: number): number | null {
  const versions = s.rows.get(id) ?? [];
  for (let i = versions.length - 1; i >= 0; i--) if (versions[i].commitTs !== null) return versions[i].value;
  return null;
}

// ---- scenarios ---------------------------------------------------------------------------------

export type AnomalyId = 'nonrepeatable' | 'phantom' | 'lostUpdate';

export interface Scenario {
  id: AnomalyId;
  title: string;
  story: string;
  rows: Record<number, number>;
  scripts: (atomic: boolean) => IsoStmt[][];
  /** Canonical interleaving that exposes the anomaly. */
  schedule: number[];
  question: string;
  /** Extracts the observable answer after the schedule runs. */
  observe: (s: IsoState) => string;
  anomaly: (s: IsoState) => boolean;
  explain: string;
}

export const SCENARIOS: Scenario[] = [
  {
    id: 'nonrepeatable',
    title: 'Неповторяемое чтение',
    story: 'T1 дважды читает баланс игрока в одной транзакции (например, проверка и затем расчёт налога). Между чтениями T2 меняет баланс и коммитит.',
    rows: { 1: 100 },
    scripts: () => [
      [{ k: 'read', id: 1, into: 'x1' }, { k: 'read', id: 1, into: 'x2' }, { k: 'commit' }],
      [{ k: 'writeRel', id: 1, add: -50 }, { k: 'commit' }],
    ],
    schedule: [0, 1, 1, 0, 0],
    question: 'Что вернёт второй SELECT в T1 (x2)?',
    observe: (s) => String(s.txs[0].locals.x2),
    anomaly: (s) => s.txs[0].locals.x1 !== s.txs[0].locals.x2,
    explain: 'В READ COMMITTED каждый оператор берёт свежий снимок, поэтому второй SELECT видит коммит T2. В REPEATABLE READ снимок один на транзакцию: оба чтения дают 100.',
  },
  {
    id: 'phantom',
    title: 'Фантом',
    story: 'T1 считает богатых игроков (bal > 100) для отчёта, T2 в это время регистрирует нового игрока с балансом 500 и коммитит.',
    rows: { 1: 100, 2: 300, 3: 900 },
    scripts: () => [
      [{ k: 'count', minBal: 100, into: 'n1' }, { k: 'count', minBal: 100, into: 'n2' }, { k: 'commit' }],
      [{ k: 'insert', id: 4, bal: 500 }, { k: 'commit' }],
    ],
    schedule: [0, 1, 1, 0, 0],
    question: 'Сколько строк насчитает второй COUNT(*) в T1 (n2)?',
    observe: (s) => String(s.txs[0].locals.n2),
    anomaly: (s) => s.txs[0].locals.n1 !== s.txs[0].locals.n2,
    explain: 'Фантом: повторный запрос по условию возвращает новые строки. В REPEATABLE READ обычный SELECT читает снимок, и новая строка невидима в обеих СУБД. Оговорка для InnoDB: блокирующее чтение (SELECT ... FOR UPDATE) читает актуальные данные и защищается next-key (gap) блокировками.',
  },
  {
    id: 'lostUpdate',
    title: 'Потерянное обновление',
    story: 'Две транзакции начисляют зарплату (+10) и премию (+20) одному игроку по схеме «прочитать в коде, прибавить, записать».',
    rows: { 1: 100 },
    scripts: (atomic) =>
      atomic
        ? [
            [{ k: 'read', id: 1, into: 'b' }, { k: 'writeRel', id: 1, add: 10 }, { k: 'commit' }],
            [{ k: 'read', id: 1, into: 'b' }, { k: 'writeRel', id: 1, add: 20 }, { k: 'commit' }],
          ]
        : [
            [{ k: 'read', id: 1, into: 'b' }, { k: 'writeAbs', id: 1, local: 'b', add: 10 }, { k: 'commit' }],
            [{ k: 'read', id: 1, into: 'b' }, { k: 'writeAbs', id: 1, local: 'b', add: 20 }, { k: 'commit' }],
          ],
    schedule: [0, 1, 0, 0, 1, 1],
    question: 'Каким будет итоговый баланс (ожидаем 100 + 10 + 20 = 130)?',
    observe: (s) => (s.txs.some((t) => t.status === 'aborted') ? `${committedValue(s, 1)} + ошибка 40001 у T2` : String(committedValue(s, 1))),
    anomaly: (s) => s.txs.every((t) => t.status === 'committed') && committedValue(s, 1) !== 130,
    explain: 'Обе транзакции прочитали 100. В READ COMMITTED (и в REPEATABLE READ InnoDB) UPDATE просто записывает 100 + 20 поверх коммита T1: +10 потеряно. PostgreSQL в REPEATABLE READ видит, что строку изменили после снимка, и обрывает T2 ошибкой сериализации. Надёжное лекарство на любом уровне: атомарный UPDATE bal = bal + ? или SELECT ... FOR UPDATE.',
  },
];

export function runScenario(sc: Scenario, level: Level, engine: DbEngine, atomic = false, schedule = sc.schedule): IsoState {
  const s = createIso(level, engine, sc.rows, sc.scripts(atomic));
  for (const i of schedule) isoStep(s, i);
  let guard = 0;
  while (s.txs.some((_, i) => isoCanStep(s, i)) && guard++ < 50) for (let i = 0; i < s.txs.length; i++) isoStep(s, i);
  return s;
}
