import { describe, expect, it } from 'vitest';
import { newCard, review, updateEf, isDue, previewIntervals } from '../src/engines/sm2';

describe('SM-2', () => {
  it('follows the classic 1, 6, I*EF interval sequence', () => {
    let c = newCard(100);
    c = review(c, 'good', 100);
    expect(c).toMatchObject({ interval: 1, reps: 1, due: 101 });
    c = review(c, 'good', 101);
    expect(c).toMatchObject({ interval: 6, reps: 2, due: 107 });
    c = review(c, 'good', 107);
    expect(c.interval).toBe(Math.round(6 * c.ef));
  });

  it('EF update matches the SM-2 formula and never drops below 1.3', () => {
    expect(updateEf(2.5, 5)).toBeCloseTo(2.6);
    expect(updateEf(2.5, 4)).toBeCloseTo(2.5);
    expect(updateEf(2.5, 3)).toBeCloseTo(2.36);
    let ef = 2.5;
    for (let i = 0; i < 50; i++) ef = updateEf(ef, 0);
    expect(ef).toBe(1.3);
  });

  it('a lapse resets repetitions and schedules for tomorrow', () => {
    let c = newCard(0);
    c = review(c, 'good', 0);
    c = review(c, 'good', 1);
    c = review(c, 'again', 7);
    expect(c).toMatchObject({ reps: 0, interval: 1, due: 8, lapses: 1 });
    expect(isDue(c, 7)).toBe(false);
    expect(isDue(c, 8)).toBe(true);
  });

  it('easy grows intervals faster than hard', () => {
    let c = newCard(0);
    c = review(c, 'good', 0);
    c = review(c, 'good', 1);
    const p = previewIntervals(c, 7);
    expect(p.easy).toBeGreaterThan(p.hard);
    expect(p.again).toBe(1);
  });
});
