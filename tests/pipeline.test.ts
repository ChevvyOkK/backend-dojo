import { describe, expect, it } from 'vitest';
import { ALL_OFF, ALL_ON, LEVELS, passes, simulate, MAX_ATTEMPTS, TIERS, type Mechanisms } from '../src/engines/pipeline';

const lvl = (id: string) => LEVELS.find((l) => l.id === id)!;
const with_ = (over: Partial<Mechanisms>): Mechanisms => ({ ...ALL_OFF, ...over });

describe('HookFlow pipeline model', () => {
  it('every level is solvable with all mechanisms on', () => {
    for (const l of LEVELS) {
      const r = simulate(ALL_ON, l);
      expect({ level: l.id, lost: r.lost, dup: r.duplicates, peakOk: passes(l, r) }).toEqual({ level: l.id, lost: 0, dup: 0, peakOk: true });
    }
  });

  it('accounting invariant: every accepted message is delivered, in the DLQ, or lost', () => {
    for (const l of LEVELS) for (const m of [ALL_OFF, ALL_ON]) {
      const r = simulate(m, l);
      const delivered = r.delivered;
      expect(delivered + r.lost + r.frames[r.frames.length - 1].dlq).toBeGreaterThanOrEqual(r.accepted);
      expect(r.lost).toBe(r.lostIds.length);
    }
  });

  it('broker outage: publishing from the handler loses events; outbox + confirms loses none', () => {
    const l = lvl('broker');
    expect(simulate(ALL_OFF, l).lost).toBeGreaterThan(0);
    expect(simulate(with_({ outbox: true }), l).lost).toBeGreaterThan(0); // relay without confirms marks rows published
    expect(simulate(with_({ outbox: true, confirms: true }), l).lost).toBe(0);
  });

  it('worker crashes: auto-ack loses, ack-after-commit duplicates, idempotent receiver fixes it', () => {
    const l = lvl('crash');
    const off = simulate(ALL_OFF, l);
    expect(off.lostIds).toContain(3);
    const ack = simulate(with_({ ackAfterCommit: true }), l);
    expect(ack.lost).toBe(0);
    expect(ack.dupIds).toEqual([6, 8]);
    // status check closes the broker redelivery, but not the crash between HTTP and the attempt record
    expect(simulate(with_({ ackAfterCommit: true, statusCheck: true }), l).dupIds).toEqual([6]);
    expect(passes(l, simulate(with_({ ackAfterCommit: true, idempotentReceiver: true }), l))).toBe(true);
  });

  it('receiver outage: no retries loses, retries without DLQ drop the broken endpoint, no jitter makes a herd', () => {
    const l = lvl('receiver');
    expect(simulate(with_({ ackAfterCommit: true }), l).lost).toBe(30);
    const noDlq = simulate(with_({ ackAfterCommit: true, retries: true, jitter: 'queues' }), l);
    expect(noDlq.lostIds).toEqual([5]);
    const noJitter = simulate(with_({ ackAfterCommit: true, retries: true, dlq: true }), l);
    expect(noJitter.lost).toBe(0);
    expect(noJitter.peakAfterRecovery).toBeGreaterThan(l.peakLimit!);
    const good = simulate(with_({ ackAfterCommit: true, retries: true, dlq: true, jitter: 'queues' }), l);
    expect(passes(l, good)).toBe(true);
  });

  it('per-message expiration + head-of-line blocking clumps a simultaneous burst back together', () => {
    const l = lvl('receiver');
    for (const seed of [1, 2, 3, 7]) {
      const hol = simulate(with_({ ackAfterCommit: true, retries: true, dlq: true, jitter: 'expiration' }), l, seed);
      const queues = simulate(with_({ ackAfterCommit: true, retries: true, dlq: true, jitter: 'queues' }), l, seed);
      expect(hol.maxLatenessTicks).toBeGreaterThan(0);
      expect(queues.maxLatenessTicks).toBe(0);
      expect(queues.peakAfterRecovery).toBeLessThan(hol.peakAfterRecovery);
    }
  });

  it('the broken endpoint gets exactly MAX_ATTEMPTS attempts before the DLQ', () => {
    const r = simulate(ALL_ON, lvl('receiver'));
    const attempts = r.frames.flatMap((f) => f.events).filter((e) => e.id === 5 && e.edge === 'worker-receiver').length;
    expect(attempts).toBe(MAX_ATTEMPTS);
    expect(MAX_ATTEMPTS).toBe(TIERS.length + 1);
    expect(r.inDlq).toBe(1);
  });

  it('jitter only delays: lateness from head-of-line blocking stays within the jitter width', () => {
    const r = simulate({ ...ALL_ON, jitter: 'expiration' }, lvl('receiver'));
    expect(r.maxLatenessTicks).toBeGreaterThanOrEqual(0);
    expect(r.maxLatenessTicks).toBeLessThanOrEqual(Math.ceil(Math.max(...TIERS) * 0.2));
  });

  it('is deterministic for a seed', () => {
    const a = simulate(ALL_ON, lvl('chaos'), 3);
    const b = simulate(ALL_ON, lvl('chaos'), 3);
    expect(a.frames.length).toBe(b.frames.length);
    expect(a.peakAfterRecovery).toBe(b.peakAfterRecovery);
  });
});
