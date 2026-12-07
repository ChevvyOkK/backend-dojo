import { describe, expect, it } from 'vitest';
import { buildBloom, bloomMayContain, crc32c, encodeRecord, Lsm, replayWal, theoreticalFp, DEFAULT_LSM, mulberryLike } from './lsm-helpers';

describe('StrataDB-like LSM', () => {
  it('CRC-32C matches the standard check value', () => {
    expect(crc32c([...new TextEncoder().encode('123456789')])).toBe(0xe3069283);
    expect(crc32c([])).toBe(0);
  });

  it('a log truncated at every byte offset replays exactly the whole records before the cut', () => {
    const recs = [{ key: 'a', value: '1' }, { key: 'bb', value: null }, { key: 'c', value: 'three' }].map(encodeRecord);
    const log = recs.flat();
    const ends: number[] = [];
    recs.reduce((n, r) => (ends.push(n + r.length), n + r.length), 0);
    for (let cut = 0; cut <= log.length; cut++) {
      const r = replayWal(log.slice(0, cut));
      expect(r.entries.length).toBe(ends.filter((e) => e <= cut).length);
    }
  });

  it('flipping any single byte never yields a wrong record, only a shorter prefix', () => {
    const entries = [{ key: 'k1', value: 'v1' }, { key: 'k2', value: 'v2' }, { key: 'k3', value: null }];
    const log = entries.map(encodeRecord).flat();
    for (let i = 0; i < log.length; i++) for (const bit of [1, 0x80]) {
      const bad = [...log];
      bad[i] ^= bit;
      const r = replayWal(bad);
      r.entries.forEach((e, j) => expect(e).toEqual(entries[j]));
      expect(r.entries.length).toBeLessThan(entries.length);
    }
  });

  it('an absurd length field is rejected without reading on', () => {
    const rec = encodeRecord({ key: 'a', value: 'b' });
    rec[4] = 0xff; rec[5] = 0xff;
    expect(replayWal(rec).reason).toMatch(/больше максимума/);
  });

  it('Bloom filter has no false negatives and a false-positive rate near theory', () => {
    const keys = Array.from({ length: 500 }, (_, i) => `key${i}`);
    const b = buildBloom(keys, 10);
    expect(keys.every((k) => bloomMayContain(b, k))).toBe(true);
    let fp = 0;
    for (let i = 0; i < 20000; i++) if (bloomMayContain(b, `other${i}`)) fp++;
    const rate = fp / 20000;
    expect(rate).toBeLessThan(theoreticalFp(10) * 2.5);
    expect(theoreticalFp(10)).toBeCloseTo(0.0082, 3);
  });

  it('flush, tiered compaction, newest wins, tombstones hide old values and are dropped at the bottom', () => {
    const db = new Lsm({ ...DEFAULT_LSM, memtableLimit: 2, compactionTrigger: 2 });
    db.put('a', '1'); db.put('b', '1'); // flush -> T1
    db.put('a', '2'); db.delete('b');   // flush -> T2, compaction T2+T1 -> tier 1 (bottom: tombstone dropped)
    expect(db.tables.length).toBe(1);
    expect(db.tables[0].tier).toBe(1);
    expect(db.tables[0].entries).toEqual([{ key: 'a', value: '2' }]);
    expect(db.get('b').value).toBeNull();
    expect(db.get('a').value).toBe('2');
    expect(db.manifest.tables).toEqual([db.tables[0].id]);
  });

  it('a tombstone above an older table is kept until the bottom', () => {
    const db = new Lsm({ ...DEFAULT_LSM, memtableLimit: 1, compactionTrigger: 3 });
    db.put('x', 'old');            // T1 tier0
    db.delete('x');                // T2 tier0 (tombstone)
    expect(db.get('x').value).toBeNull();
    expect(db.get('x').trace.some((s) => s.result === 'tombstone')).toBe(true);
  });

  it('kill -9 mid-record with SyncPolicy::Always: every acknowledged write survives', () => {
    const rnd = mulberryLike(5);
    for (let trial = 0; trial < 50; trial++) {
      const db = new Lsm({ ...DEFAULT_LSM, memtableLimit: 100 });
      for (let i = 0; i < 5; i++) db.put(`k${i}`, `v${i}`);
      db.crash(trial % 2 ? 'process' : 'power', 'inflight', rnd);
      const r = db.recover();
      expect(r.missingAcked).toEqual([]);
      expect(db.get('inflight').value).toBeNull();
    }
  });

  it('power loss with SyncPolicy::Never loses unsynced acknowledged writes; process crash does not', () => {
    const a = new Lsm({ ...DEFAULT_LSM, memtableLimit: 100, sync: 'never' });
    for (let i = 0; i < 4; i++) a.put(`k${i}`, 'v');
    a.crash('power');
    expect(a.recover().missingAcked.length).toBe(4);
    const b = new Lsm({ ...DEFAULT_LSM, memtableLimit: 100, sync: 'never' });
    for (let i = 0; i < 4; i++) b.put(`k${i}`, 'v');
    b.crash('process');
    expect(b.recover().missingAcked.length).toBe(0);
  });

  it('flushed data survives power loss even with SyncPolicy::Never', () => {
    const db = new Lsm({ ...DEFAULT_LSM, memtableLimit: 2, sync: 'never' });
    db.put('a', '1'); db.put('b', '2'); // flushed (tables are fsynced)
    db.put('c', '3');                   // only in the unsynced log
    db.crash('power');
    const r = db.recover();
    expect(r.missingAcked.map((m) => m.key)).toEqual(['c']);
    expect(db.get('a').value).toBe('1');
  });
});
