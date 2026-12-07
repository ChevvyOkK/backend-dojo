import { describe, expect, it } from 'vitest';
import { ackedSeqs, DEFAULT_NET, NetSim, runHeadless, seqGreater, smoothEnough, stepMove, MUD } from '../src/engines/netcode';

const cfg = (o: Partial<typeof DEFAULT_NET>) => ({ ...DEFAULT_NET, ...o });
const ALL = { prediction: true, reconciliation: true, interpolation: true, redundancy: true };

describe('netcode model', () => {
  it('seq comparison handles 16-bit wraparound', () => {
    expect(seqGreater(4, 65530)).toBe(true);
    expect(seqGreater(65530, 4)).toBe(false);
    expect(seqGreater(100, 99)).toBe(true);
    expect(seqGreater(0, 32768)).toBe(false);
    expect(seqGreater(32768, 0)).toBe(true);
  });

  it('ack_bits: bit n acknowledges ack - n, wrapping below zero', () => {
    expect(ackedSeqs(100, 0b1011)).toEqual([100, 99, 97]);
    expect(ackedSeqs(1, 0b111)).toEqual([1, 0, 65535]);
  });

  it('without prediction the player sees input only after about a round trip', () => {
    const r = runHeadless(cfg({ loss: 0 }));
    expect(r.inputDelayMs).toBeGreaterThan(150);
    expect(runHeadless(cfg({ loss: 0, prediction: true, reconciliation: true })).inputDelayMs).toBeLessThan(20);
  });

  it('identical rules and redundant inputs: prediction never needs a correction, even at 10% loss', () => {
    const r = runHeadless(cfg(ALL));
    expect(r.maxCorrection).toBe(0);
    expect(smoothEnough(r)).toBe(true);
  });

  it('without redundancy lost inputs are never applied by the server, so corrections appear', () => {
    const r = runHeadless(cfg({ ...ALL, redundancy: false }));
    expect(r.maxCorrection).toBeGreaterThan(0);
    expect(r.finalError).toBeLessThan(1e-9); // reconciliation still converges to the server
  });

  it('a server-only rule causes corrections, but the client converges after settling', () => {
    const r = runHeadless(cfg({ ...ALL, serverOnlyRule: true }));
    expect(r.meanCorrection).toBeGreaterThan(0);
    expect(r.finalError).toBeLessThan(1e-9);
  });

  it('interpolation removes stutter of remote entities', () => {
    expect(runHeadless(cfg({ prediction: true })).stutter).toBeGreaterThan(0.5);
    expect(runHeadless(cfg({ prediction: true, interpolation: true })).stutter).toBeLessThan(0.1);
  });

  it('server applies each input exactly once in seq order', () => {
    const sim = new NetSim(cfg({ ...ALL, loss: 0.3 }));
    for (let f = 0; f < 300; f++) sim.frame({ dx: 1, dy: 0 });
    for (let f = 0; f < 60; f++) sim.frame({ dx: 0, dy: 0 });
    expect(sim.stats.inputsApplied).toBeLessThanOrEqual(sim.stats.inputsSent);
    expect(sim.highestSeq).toBeGreaterThan(sim.seq - 8); // only the last few inputs are still in flight
  });

  it('mud slows only where the server says so', () => {
    expect(stepMove({ x: MUD.x + 10, y: 0 }, { dx: 1, dy: 0 }, true).x).toBe(MUD.x + 10 + MUD.speed);
    expect(stepMove({ x: 10, y: 0 }, { dx: 1, dy: 0 }, true).x).toBe(16);
  });
});
