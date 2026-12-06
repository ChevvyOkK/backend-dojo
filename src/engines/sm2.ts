// SM-2 spaced repetition (Wozniak, 1987), with the four Anki-style buttons mapped onto quality 0..5.
export interface CardState {
  /** Easiness factor, >= 1.3. */
  ef: number;
  /** Current interval in days. */
  interval: number;
  /** Successful reviews in a row. */
  reps: number;
  /** Day number when the card is due. */
  due: number;
  lapses: number;
}

export type Grade = 'again' | 'hard' | 'good' | 'easy';
export const QUALITY: Record<Grade, number> = { again: 1, hard: 3, good: 4, easy: 5 };

export function newCard(today: number): CardState {
  return { ef: 2.5, interval: 0, reps: 0, due: today, lapses: 0 };
}

export function updateEf(ef: number, q: number): number {
  const next = ef + (0.1 - (5 - q) * (0.08 + (5 - q) * 0.02));
  return Math.max(1.3, Math.round(next * 1000) / 1000);
}

export function review(card: CardState, grade: Grade, today: number): CardState {
  const q = QUALITY[grade];
  if (q < 3) {
    // Failed: start the repetition sequence again, review again tomorrow. EF still drops.
    return { ef: updateEf(card.ef, q), interval: 1, reps: 0, due: today + 1, lapses: card.lapses + 1 };
  }
  // EF is updated first and the new EF is used for the interval, so the grade you press already
  // affects this interval (the original description leaves the order open; many implementations do this).
  const ef = updateEf(card.ef, q);
  let interval: number;
  if (card.reps === 0) interval = 1;
  else if (card.reps === 1) interval = 6;
  else interval = Math.round(card.interval * ef);
  return { ef, interval, reps: card.reps + 1, due: today + interval, lapses: card.lapses };
}

/** Preview of the next interval for each button (shown under the grade buttons). */
export function previewIntervals(card: CardState, today: number): Record<Grade, number> {
  const out = {} as Record<Grade, number>;
  for (const g of ['again', 'hard', 'good', 'easy'] as Grade[]) out[g] = review(card, g, today).interval;
  return out;
}

export function isDue(card: CardState | undefined, today: number): boolean {
  return !card || card.due <= today;
}
