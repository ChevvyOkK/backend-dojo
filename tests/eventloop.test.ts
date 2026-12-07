import { describe, expect, it } from 'vitest';
import { PUZZLES, runLoop, printProgram, type Stmt } from '../src/engines/eventloop';
import { simulateLoop, DEFAULT_PARAMS, percentile, hashMs } from '../src/engines/loopsim';

const out = (id: string) => runLoop(PUZZLES.find((p) => p.id === id)!.program).output.join(' ');
const L = (v: string): Stmt => ({ k: 'log', v });

describe('event loop scheduler (Node.js, CommonJS)', () => {
  it('sync code, then nextTick, then promise microtasks, then timers', () => {
    expect(out('p1')).toBe('A C B');
    expect(out('p2')).toBe('C B A');
    expect(out('p3')).toBe('D C B A');
  });
  it('async function runs synchronously until await', () => {
    expect(out('p4')).toBe('1 2 4 3');
  });
  it('promise chains interleave one link at a time', () => {
    expect(out('p5')).toBe('a1 b1 a2 b2');
  });
  it('microtasks run between timer callbacks (Node >= 11)', () => {
    expect(out('p6')).toBe('T1 P1 T2');
  });
  it('timers are ordered by due time', () => {
    expect(out('p7')).toBe('micro fast slow');
  });
  it('boss puzzle: nextTick queued from a microtask waits for the microtask queue to drain', () => {
    expect(out('p8')).toBe('S F1 N P F2 NP P2 PN T TN');
  });
  it('setTimeout 0 is clamped to 1 ms, so a 1 ms timer created first runs first', () => {
    const r = runLoop([{ k: 'timeout', ms: 1, body: [L('one')] }, { k: 'timeout', ms: 0, body: [L('zero')] }]);
    expect(r.output).toEqual(['one', 'zero']);
  });
  it('frames end with empty queues and print readable code', () => {
    const r = runLoop(PUZZLES[7].program);
    const last = r.frames[r.frames.length - 1];
    expect(last.micro.length + last.ticks.length + last.timers.length + last.stack.length).toBe(0);
    expect(printProgram(PUZZLES[2].program)).toContain('process.nextTick(() => {');
  });
});

describe('bcrypt latency model', () => {
  it('percentile uses nearest rank', () => {
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95)).toBe(10);
    expect(percentile([1, 2, 3, 4], 50)).toBe(2);
  });
  it('cost doubles hash time per step', () => {
    expect(hashMs(11)).toBeCloseTo(hashMs(10) * 2);
  });
  it('inline cost-10 hashing creates a tail; cost 4 or a worker pool removes it', () => {
    const inline = simulateLoop({ ...DEFAULT_PARAMS, mode: 'async' });
    const sync = simulateLoop({ ...DEFAULT_PARAMS, mode: 'sync' });
    const cheap = simulateLoop({ ...DEFAULT_PARAMS, mode: 'async', cost: 4 });
    const pool = simulateLoop({ ...DEFAULT_PARAMS, mode: 'workers', workers: 2 });
    expect(inline.game.p50).toBeLessThan(10);
    expect(inline.game.p95).toBeGreaterThan(10 * inline.game.p50);
    expect(sync.game.p95).toBeGreaterThan(inline.game.p95);
    expect(cheap.game.p95).toBeLessThan(10);
    expect(pool.game.p95).toBeLessThan(10);
    expect(pool.login.p50).toBeGreaterThanOrEqual(hashMs(10));
  });
  it('is deterministic for a seed', () => {
    expect(simulateLoop(DEFAULT_PARAMS).game.p95).toBe(simulateLoop(DEFAULT_PARAMS).game.p95);
  });
});
