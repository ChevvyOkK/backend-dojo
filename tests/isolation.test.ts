import { describe, expect, it } from 'vitest';
import { committedValue, createIso, isoStep, runScenario, SCENARIOS } from '../src/engines/isolation';

const sc = (id: string) => SCENARIOS.find((s) => s.id === id)!;

describe('isolation sandbox', () => {
  it('non-repeatable read happens in RC, not in RR', () => {
    for (const engine of ['innodb', 'postgres'] as const) {
      const rc = runScenario(sc('nonrepeatable'), 'RC', engine);
      expect(rc.txs[0].locals).toMatchObject({ x1: 100, x2: 50 });
      const rr = runScenario(sc('nonrepeatable'), 'RR', engine);
      expect(rr.txs[0].locals).toMatchObject({ x1: 100, x2: 100 });
    }
  });

  it('phantom appears in RC, the snapshot hides it in RR', () => {
    const rc = runScenario(sc('phantom'), 'RC', 'innodb');
    expect(rc.txs[0].locals).toMatchObject({ n1: 2, n2: 3 });
    const rr = runScenario(sc('phantom'), 'RR', 'postgres');
    expect(rr.txs[0].locals).toMatchObject({ n1: 2, n2: 2 });
  });

  it('lost update: RC and InnoDB RR lose +10, PostgreSQL RR aborts T2', () => {
    expect(committedValue(runScenario(sc('lostUpdate'), 'RC', 'innodb'), 1)).toBe(120);
    expect(committedValue(runScenario(sc('lostUpdate'), 'RR', 'innodb'), 1)).toBe(120);
    const pg = runScenario(sc('lostUpdate'), 'RR', 'postgres');
    expect(pg.txs[1].status).toBe('aborted');
    expect(committedValue(pg, 1)).toBe(110);
  });

  it('atomic relative UPDATE never loses an update', () => {
    for (const level of ['RC', 'RR'] as const) {
      expect(committedValue(runScenario(sc('lostUpdate'), level, 'innodb', true), 1)).toBe(130);
    }
  });

  it('uncommitted writes are invisible and writers block on the row lock', () => {
    const s = createIso('RC', 'innodb', { 1: 100 }, [
      [{ k: 'writeRel', id: 1, add: 5 }, { k: 'commit' }],
      [{ k: 'read', id: 1, into: 'v' }, { k: 'writeRel', id: 1, add: 1 }, { k: 'commit' }],
    ]);
    isoStep(s, 0);
    isoStep(s, 1);
    expect(s.txs[1].locals.v).toBe(100); // no dirty read
    isoStep(s, 1);
    expect(s.txs[1].status).toBe('blocked');
    isoStep(s, 0); // commit
    isoStep(s, 1); // retry the write on the newest committed version
    isoStep(s, 1);
    expect(committedValue(s, 1)).toBe(106);
  });
});
