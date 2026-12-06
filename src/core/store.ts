// Persistent player progress. Everything lives in localStorage under one key, so export/import is a
// single JSON document. The store is a tiny observable: components subscribe through useStore().
import { useEffect, useState } from 'preact/hooks';
import type { CardState } from '../engines/sm2';

export const STORAGE_KEY = 'backend-dojo:v1';

export interface Progress {
  version: 1;
  xp: number;
  /** zoneId -> set of completed challenge ids (stars). */
  stars: Record<string, string[]>;
  /** zoneId -> boss quiz passed */
  boss: Record<string, boolean>;
  achievements: Record<string, number>; // id -> unlock timestamp
  /** Local dates (YYYY-MM-DD) with any activity. */
  activeDays: string[];
  cards: Record<string, CardState>;
  reviews: number;
  /** plan task id -> done timestamp */
  plan: Record<string, number>;
  planStart: string | null;
  mocks: { at: number; score: number; weak: string[] }[];
  counters: Record<string, number>;
  settings: { sound: boolean; reducedMotion: boolean };
}

export function emptyProgress(): Progress {
  return {
    version: 1,
    xp: 0,
    stars: {},
    boss: {},
    achievements: {},
    activeDays: [],
    cards: {},
    reviews: 0,
    plan: {},
    planStart: null,
    mocks: [],
    counters: {},
    settings: { sound: false, reducedMotion: false },
  };
}

/** Accepts anything parsed from JSON and returns a valid Progress, keeping known fields only. */
export function sanitize(raw: unknown): Progress {
  const base = emptyProgress();
  if (!raw || typeof raw !== 'object') return base;
  const r = raw as Record<string, unknown>;
  const obj = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, never>) : null);
  if (typeof r.xp === 'number' && Number.isFinite(r.xp) && r.xp >= 0) base.xp = Math.floor(r.xp);
  if (obj(r.stars)) {
    for (const [k, v] of Object.entries(r.stars as Record<string, unknown>)) {
      if (Array.isArray(v)) base.stars[k] = v.filter((x): x is string => typeof x === 'string');
    }
  }
  if (obj(r.boss)) for (const [k, v] of Object.entries(r.boss as Record<string, unknown>)) base.boss[k] = v === true;
  if (obj(r.achievements)) {
    for (const [k, v] of Object.entries(r.achievements as Record<string, unknown>)) if (typeof v === 'number') base.achievements[k] = v;
  }
  if (Array.isArray(r.activeDays)) base.activeDays = r.activeDays.filter((d): d is string => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d));
  if (obj(r.cards)) {
    for (const [k, v] of Object.entries(r.cards as Record<string, unknown>)) {
      const c = v as Partial<CardState>;
      if (c && typeof c.ef === 'number' && typeof c.interval === 'number' && typeof c.reps === 'number' && typeof c.due === 'number') {
        base.cards[k] = { ef: c.ef, interval: c.interval, reps: c.reps, due: c.due, lapses: typeof c.lapses === 'number' ? c.lapses : 0 };
      }
    }
  }
  if (typeof r.reviews === 'number') base.reviews = r.reviews;
  if (obj(r.plan)) for (const [k, v] of Object.entries(r.plan as Record<string, unknown>)) if (typeof v === 'number') base.plan[k] = v;
  if (typeof r.planStart === 'string') base.planStart = r.planStart;
  if (Array.isArray(r.mocks)) {
    base.mocks = r.mocks
      .filter((m): m is Progress['mocks'][number] => !!m && typeof m.at === 'number' && typeof m.score === 'number' && Array.isArray(m.weak))
      .slice(-50);
  }
  if (obj(r.counters)) for (const [k, v] of Object.entries(r.counters as Record<string, unknown>)) if (typeof v === 'number') base.counters[k] = v;
  const s = obj(r.settings) as { sound?: unknown; reducedMotion?: unknown } | null;
  if (s) base.settings = { sound: s.sound === true, reducedMotion: s.reducedMotion === true };
  return base;
}

function load(): Progress {
  try {
    const text = localStorage.getItem(STORAGE_KEY);
    return text ? sanitize(JSON.parse(text)) : emptyProgress();
  } catch {
    return emptyProgress();
  }
}

let state: Progress = typeof localStorage === 'undefined' ? emptyProgress() : load();
const listeners = new Set<() => void>();

export function getState(): Progress {
  return state;
}

export function setState(mutate: (draft: Progress) => void): void {
  const next = structuredClone(state);
  mutate(next);
  state = next;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    /* storage full or disabled: progress stays in memory */
  }
  listeners.forEach((l) => l());
}

export function replaceState(p: Progress): void {
  setState((d) => Object.assign(d, p));
}

export function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useStore(): Progress {
  const [, force] = useState(0);
  useEffect(() => subscribe(() => force((n) => n + 1)), []);
  return state;
}
