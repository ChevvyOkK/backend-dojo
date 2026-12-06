import { describe, expect, it } from 'vitest';
import { checkInvariants, createBank, dataOk, exploreAll, runSchedule, step, type Transfer } from '../src/engines/bank';

const double: Transfer[] = [
  { from: 'A', to: 'B', amount: 80 },
  { from: 'A', to: 'B', amount: 80 },
];
const opposite: Transfer[] = [
  { from: 'A', to: 'B', amount: 30 },
  { from: 'B', to: 'A', amount: 20 },
];
const init = { A: 100, B: 100 };

describe('bank engine', () => {
  it('serial naive execution is correct', () => {
    const s = runSchedule(init, double, 'naive', [0, 0, 0, 0, 0, 0, 0, 0]);
    expect(s.rows.A.committed).toBe(20);
    expect(s.txs[1].status).toBe('rolledback');
    expect(dataOk(checkInvariants(s))).toBe(true);
  });

  it('naive read-modify-write loses an update when both read before writing', () => {
    // T1 reads A, B; T2 reads A, B; both pass the check; then they write stale values.
    const s = runSchedule(init, double, 'naive', [0, 0, 0, 0, 1, 1, 1, 1, 0, 0, 0, 0, 1, 1, 1, 1]);
    expect(s.txs.every((t) => t.status === 'committed')).toBe(true);
    expect(s.rows.A.committed).toBe(20);
    expect(s.rows.B.committed).toBe(180);
    const inv = checkInvariants(s);
    expect(inv.ledger).toBe(false); // two debits of 80 recorded, balance moved once
  });

  it('a blocked UPDATE waits for COMMIT and the waiter retries', () => {
    const s = createBank(init, double, 'conditional');
    step(s, 0); step(s, 0); // T1 BEGIN, UPDATE A (locks A)
    step(s, 1); step(s, 1); // T2 BEGIN, UPDATE A -> blocks
    expect(s.txs[1].status).toBe('blocked');
    step(s, 0); step(s, 0); step(s, 0); // T1 UPDATE B, INSERT, COMMIT
    step(s, 1); // T2 retries: bal = 20 < 80 -> 0 rows -> rollback
    expect(s.txs[1].status).toBe('rolledback');
    expect(s.rows.A.committed).toBe(20);
  });

  it('opposite transfers with sender-first locking can deadlock; the victim is rolled back', () => {
    const s = createBank(init, opposite, 'forUpdate');
    step(s, 0); step(s, 0); // T1 locks A
    step(s, 1); step(s, 1); // T2 locks B
    step(s, 0); // T1 wants B -> blocked
    step(s, 1); // T2 wants A -> cycle
    expect(s.deadlocks).toBe(1);
    expect(s.txs[1].status).toBe('rolledback');
    expect(s.lastCycle).toEqual([1, 0]);
  });

  it('model checker: naive breaks invariants, conditional/FOR UPDATE keep them for same-direction transfers', () => {
    expect(exploreAll(init, double, 'naive').violations).toBeGreaterThan(0);
    for (const st of ['conditional', 'forUpdate', 'forUpdateSorted'] as const) {
      const r = exploreAll(init, double, st);
      expect(r.violations, st).toBe(0);
      expect(r.deadlocks, st).toBe(0);
    }
  });

  it('model checker: only ascending-id locking avoids deadlocks for opposite transfers', () => {
    expect(exploreAll(init, opposite, 'conditional').deadlocks).toBeGreaterThan(0);
    expect(exploreAll(init, opposite, 'forUpdate').deadlocks).toBeGreaterThan(0);
    const sorted = exploreAll(init, opposite, 'forUpdateSorted');
    expect(sorted.deadlocks).toBe(0);
    expect(sorted.violations).toBe(0);
    expect(sorted.schedules).toBeGreaterThan(1);
  });

  it('deadlock victims never break data invariants (rollback restores rows)', () => {
    const r = exploreAll(init, opposite, 'forUpdate');
    expect(r.violations).toBe(0);
  });
});
