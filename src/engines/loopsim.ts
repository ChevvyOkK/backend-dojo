// Discrete-event model of a game server's single JavaScript thread under load, to show why CPU-heavy
// password hashing on the main thread creates a latency tail for everyone.
//
// Model (a simplification of rp-loadtest's scenario, not a replay of it):
// - N players join during a ramp-up and each logs in first (one bcrypt hash), then plays in a closed loop:
//   think 100–400 ms, send a gameplay request, wait for the reply. A small share of later actions are
//   re-logins.
// - A gameplay request costs a little CPU on the main thread, waits for I/O (database round trip, the
//   thread is free meanwhile) and costs a little CPU again to build the reply.
// - The main thread runs tasks one at a time in FIFO order (the event loop), never preempting a task.
// - bcrypt cost c takes BASE_HASH_MS × 2^(c − 10) of CPU.
//   inline-sync: one task of that length on the main thread;
//   inline-async: the same CPU split into slices; after each slice the next one is queued at the back
//                 (that is what the async bcryptjs API does between event-loop turns);
//   workers: the main thread only posts a message; the hash runs on the least busy of k worker threads.

import { mulberry32 } from './pipeline';

export type HashMode = 'sync' | 'async' | 'workers';

export interface LoopSimParams {
  players: number;
  cost: number;
  mode: HashMode;
  workers: number;
  sliceMs: number;
  rampMs: number;
  durationMs: number;
  reloginShare: number;
  seed: number;
}

export const DEFAULT_PARAMS: LoopSimParams = {
  players: 50, cost: 10, mode: 'async', workers: 2, sliceMs: 10, rampMs: 5000, durationMs: 25000, reloginShare: 0.02, seed: 1,
};

export const BASE_HASH_MS = 90;
const GAME_CPU_IN = 0.4;
const GAME_IO = 2.0;
const GAME_CPU_OUT = 0.3;
const POST_CPU = 0.05;

export interface Sample { t: number; latency: number; kind: 'game' | 'login' }
export interface LoopSimResult {
  samples: Sample[];
  game: { p50: number; p95: number; p99: number; n: number };
  login: { p50: number; p95: number; n: number };
  busyShare: number;
}

export function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

export function hashMs(cost: number): number {
  return BASE_HASH_MS * Math.pow(2, cost - 10);
}

interface Task { cpu: number; at: number; then: (end: number) => void }

export function simulateLoop(p: LoopSimParams): LoopSimResult {
  const rnd = mulberry32(p.seed);
  // Future events (arrivals, I/O completions) as a sorted list of [time, fn].
  const events: { t: number; fn: () => void; seq: number }[] = [];
  let seq = 0;
  const at = (t: number, fn: () => void) => {
    events.push({ t, fn, seq: seq++ });
  };
  const runQueue: Task[] = [];
  let threadFreeAt = 0;
  let busy = 0;
  const workerFreeAt = Array(Math.max(1, p.workers)).fill(0);
  const workerPending = Array(Math.max(1, p.workers)).fill(0);
  const samples: Sample[] = [];
  const H = hashMs(p.cost);

  let now = 0;
  const enqueue = (task: Omit<Task, 'at'>) => runQueue.push({ ...task, at: now });

  const startHash = (done: (end: number) => void) => {
    if (p.mode === 'sync') {
      enqueue({ cpu: H, then: done });
    } else if (p.mode === 'async') {
      let left = H;
      const slice = () => {
        const cpu = Math.min(p.sliceMs, left);
        enqueue({ cpu, then: (end) => { left -= cpu; if (left > 1e-9) slice(); else done(end); } });
      };
      slice();
    } else {
      enqueue({
        cpu: POST_CPU,
        then: (end) => {
          // least busy worker first (as in auth.password.ts)
          let w = 0;
          for (let i = 1; i < workerPending.length; i++) if (workerPending[i] < workerPending[w]) w = i;
          workerPending[w]++;
          const start = Math.max(end, workerFreeAt[w]);
          workerFreeAt[w] = start + H;
          at(start + H, () => { workerPending[w]--; enqueue({ cpu: POST_CPU, then: done }); });
        },
      });
    }
  };

  const think = () => 100 + rnd() * 300;

  const action = (player: number, arrived: number, first: boolean) => {
    if (arrived > p.durationMs) return;
    const isLogin = first || rnd() < p.reloginShare;
    if (isLogin) {
      startHash((end) => {
        samples.push({ t: arrived, latency: end - arrived, kind: 'login' });
        at(end + think(), () => action(player, now, false));
      });
    } else {
      enqueue({
        cpu: GAME_CPU_IN,
        then: (end) => at(end + GAME_IO, () => enqueue({
          cpu: GAME_CPU_OUT,
          then: (end2) => {
            samples.push({ t: arrived, latency: end2 - arrived, kind: 'game' });
            at(end2 + think(), () => action(player, now, false));
          },
        })),
      });
    }
  };

  for (let i = 0; i < p.players; i++) {
    const t0 = (i / p.players) * p.rampMs + rnd() * 50;
    at(t0, () => action(i, now, true));
  }

  // Global time order: run the head task when the thread is free before the next event; otherwise
  // deliver the next event (an arrival or an I/O completion) at its own time.
  let guard = 0;
  let last = 0;
  while ((events.length || runQueue.length) && guard++ < 5_000_000) {
    events.sort((a, b) => a.t - b.t || a.seq - b.seq);
    const nextEvent = events.length ? events[0].t : Infinity;
    if (runQueue.length && Math.max(threadFreeAt, runQueue[0].at) <= nextEvent) {
      const task = runQueue.shift()!;
      const start = Math.max(threadFreeAt, task.at);
      const end = start + task.cpu;
      busy += task.cpu;
      threadFreeAt = end;
      now = end;
      last = Math.max(last, end);
      task.then(end);
      continue;
    }
    if (!events.length) break;
    const e = events.shift()!;
    now = e.t;
    if (now > p.durationMs + 5000) break;
    e.fn();
  }

  const game = samples.filter((s) => s.kind === 'game').map((s) => s.latency).sort((a, b) => a - b);
  const login = samples.filter((s) => s.kind === 'login').map((s) => s.latency).sort((a, b) => a - b);
  return {
    samples: samples.sort((a, b) => a.t - b.t),
    game: { p50: percentile(game, 50), p95: percentile(game, 95), p99: percentile(game, 99), n: game.length },
    login: { p50: percentile(login, 50), p95: percentile(login, 95), n: login.length },
    busyShare: busy / Math.max(1, last),
  };
}
