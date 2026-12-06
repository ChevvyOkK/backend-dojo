// Game meta: XP, belts (levels), stars, achievements, streak. All mutations go through here so that
// toasts, sounds and achievement checks happen in one place.
import { setState, getState, type Progress } from './store';
import { localDay, streak } from './dates';
import { play } from './sound';
import { ACHIEVEMENTS } from '../content/achievements';

export interface Belt { name: string; color: string; min: number }

export const BELTS: Belt[] = [
  { name: 'Белый пояс', color: '#e8e4dc', min: 0 },
  { name: 'Жёлтый пояс', color: '#ffd23f', min: 150 },
  { name: 'Оранжевый пояс', color: '#ff9f1c', min: 400 },
  { name: 'Зелёный пояс', color: '#39d0a3', min: 800 },
  { name: 'Синий пояс', color: '#5aa9e6', min: 1300 },
  { name: 'Коричневый пояс', color: '#b07a4f', min: 2000 },
  { name: 'Чёрный пояс', color: '#111315', min: 2900 },
  { name: 'Чёрный пояс, 2 дан', color: '#111315', min: 4000 },
  { name: 'Сэнсэй', color: '#ff5a36', min: 5500 },
];

export function beltFor(xp: number): { belt: Belt; index: number; next: Belt | null; progress: number } {
  let index = 0;
  for (let i = 0; i < BELTS.length; i++) if (xp >= BELTS[i].min) index = i;
  const belt = BELTS[index];
  const next = BELTS[index + 1] ?? null;
  const progress = next ? (xp - belt.min) / (next.min - belt.min) : 1;
  return { belt, index, next, progress };
}

// ---- toasts ------------------------------------------------------------------------------------
export interface Toast { id: number; title: string; body?: string; kind: 'xp' | 'ach' | 'level' | 'info' | 'star' }
let toastId = 0;
const toastListeners = new Set<(t: Toast) => void>();
export function onToast(fn: (t: Toast) => void): () => void {
  toastListeners.add(fn);
  return () => toastListeners.delete(fn);
}
export function toast(t: Omit<Toast, 'id'>): void {
  const full = { ...t, id: ++toastId };
  toastListeners.forEach((l) => l(full));
}

// ---- mutations ---------------------------------------------------------------------------------
function touchDay(d: Progress) {
  const today = localDay();
  if (!d.activeDays.includes(today)) d.activeDays = [...d.activeDays, today].slice(-400);
}

export function awardXp(amount: number, reason?: string): void {
  const before = beltFor(getState().xp).index;
  setState((d) => {
    d.xp += amount;
    touchDay(d);
  });
  const after = beltFor(getState().xp);
  if (reason) toast({ kind: 'xp', title: `+${amount} XP`, body: reason });
  if (after.index > before) {
    play('level');
    toast({ kind: 'level', title: `Новый ранг: ${after.belt.name}`, body: 'Так держать. Путь продолжается.' });
  }
  checkAchievements();
}

/** Marks a challenge done. Returns true if it is new (and awards XP). */
export function completeChallenge(zone: string, id: string, xp = 60, title?: string): boolean {
  const have = getState().stars[zone] ?? [];
  if (have.includes(id)) return false;
  setState((d) => {
    d.stars[zone] = [...(d.stars[zone] ?? []), id];
    touchDay(d);
  });
  play('star');
  toast({ kind: 'star', title: 'Испытание пройдено', body: title });
  awardXp(xp);
  return true;
}

export function passBoss(zone: string): boolean {
  if (getState().boss[zone]) return false;
  setState((d) => {
    d.boss[zone] = true;
  });
  play('star');
  toast({ kind: 'star', title: 'Босс повержен', body: 'Печать зоны получена' });
  awardXp(100);
  return true;
}

export function bump(counter: string, by = 1): number {
  setState((d) => {
    d.counters[counter] = (d.counters[counter] ?? 0) + by;
    touchDay(d);
  });
  checkAchievements();
  return getState().counters[counter];
}

export function unlock(id: string): void {
  if (getState().achievements[id]) return;
  const a = ACHIEVEMENTS.find((x) => x.id === id);
  if (!a) return;
  setState((d) => {
    d.achievements[id] = Date.now();
  });
  play('good');
  toast({ kind: 'ach', title: `Достижение: ${a.title}`, body: a.description });
}

export function checkAchievements(): void {
  const s = getState();
  for (const a of ACHIEVEMENTS) {
    if (!s.achievements[a.id] && a.check?.(s, { streak: streak(s.activeDays) })) unlock(a.id);
  }
}
