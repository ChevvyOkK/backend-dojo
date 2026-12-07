// Netcode model after SwarmArena: a 30 Hz authoritative server, a client that sends one input per tick
// over a lossy, delayed link, client-side prediction with reconciliation (drop acknowledged inputs,
// reset to the server state, replay the rest), and entity interpolation 3 ticks (100 ms) in the past.
import { mulberry32 } from './pipeline';

export const TICK_MS = 1000 / 30;
export const FRAME_MS = 1000 / 60;
export const SPEED = 6;
export const INTERP_TICKS = 3;
export const MAX_REDUNDANT = 8;
export const W = 600, H = 300;
export const MUD = { x: 260, y: 0, w: 80, h: 300, speed: 2 };

export interface NetParams {
  latencyMs: number; // one way
  jitterMs: number;
  loss: number;
  prediction: boolean;
  reconciliation: boolean;
  interpolation: boolean;
  redundancy: boolean;
  /** The server applies a rule the client does not know (mud slows the player). */
  serverOnlyRule: boolean;
  seed: number;
}

export const DEFAULT_NET: NetParams = { latencyMs: 75, jitterMs: 10, loss: 0.1, prediction: false, reconciliation: false, interpolation: false, redundancy: false, serverOnlyRule: false, seed: 3 };

export interface Input { seq: number; dx: number; dy: number }
interface Vec { x: number; y: number }
interface Snapshot { tick: number; player: Vec; bot: Vec; lastInputSeq: number; receivedAt: number }
interface Packet { at: number; to: 'server' | 'client'; inputs?: Input[]; snap?: Omit<Snapshot, 'receivedAt'> }

export function stepMove(p: Vec, inp: { dx: number; dy: number }, mud: boolean): Vec {
  const len = Math.hypot(inp.dx, inp.dy) || 1;
  const inMud = mud && p.x >= MUD.x && p.x <= MUD.x + MUD.w;
  const s = inMud ? MUD.speed : SPEED;
  return { x: Math.min(W, Math.max(0, p.x + (inp.dx / len) * s)), y: Math.min(H, Math.max(0, p.y + (inp.dy / len) * s)) };
}

const botAt = (tick: number): Vec => ({ x: 450 + Math.cos(tick * 0.06) * 90, y: 150 + Math.sin(tick * 0.06) * 90 });

export interface NetStats {
  corrections: number[];
  stutterFrames: number;
  frames: number;
  inputsSent: number;
  inputsApplied: number;
  packetsLost: number;
}

export class NetSim {
  t = 0;
  rnd: () => number;
  packets: Packet[] = [];
  // server
  serverTick = 0;
  serverAcc = 0;
  serverPlayer: Vec = { x: 100, y: 150 };
  highestSeq = 0;
  // client
  clientAcc = 0;
  seq = 0;
  pending: Input[] = [];
  predicted: Vec = { x: 100, y: 150 };
  snaps: Snapshot[] = [];
  latestServerPlayer: Vec = { x: 100, y: 150 };
  renderOwn: Vec = { x: 100, y: 150 };
  renderBot: Vec = botAt(0);
  lastRenderBot: Vec | null = null;
  lastCorrection = 0;
  interpClock: number | null = null;
  // input delay measurement: when the input direction changes, how long until the displayed player moves that way
  private lastDir = { dx: 0, dy: 0 };
  private dirChangedAt: number | null = null;
  private lastOwn: Vec = { x: 100, y: 150 };
  delays: number[] = [];
  stats: NetStats = { corrections: [], stutterFrames: 0, frames: 0, inputsSent: 0, inputsApplied: 0, packetsLost: 0 };

  constructor(public p: NetParams) {
    this.rnd = mulberry32(p.seed);
  }

  private send(to: Packet['to'], body: Omit<Packet, 'at' | 'to'>) {
    if (this.rnd() < this.p.loss) { this.stats.packetsLost++; return; }
    const delay = this.p.latencyMs + (this.rnd() * 2 - 1) * this.p.jitterMs;
    this.packets.push({ at: this.t + Math.max(1, delay), to, ...body });
  }

  /** Advances one render frame (1/60 s) with the player's current input direction. */
  frame(dir: { dx: number; dy: number }): void {
    this.t += FRAME_MS;
    // deliver packets
    const due = this.packets.filter((pk) => pk.at <= this.t).sort((a, b) => a.at - b.at);
    this.packets = this.packets.filter((pk) => pk.at > this.t);
    for (const pk of due) pk.to === 'server' ? this.onServerPacket(pk) : this.onClientPacket(pk);

    // client tick: sample input, predict, send (with redundancy)
    this.clientAcc += FRAME_MS;
    while (this.clientAcc >= TICK_MS) {
      this.clientAcc -= TICK_MS;
      const inp: Input = { seq: ++this.seq, dx: dir.dx, dy: dir.dy };
      this.pending.push(inp);
      if (this.pending.length > 120) this.pending.shift();
      if (this.p.prediction) this.predicted = stepMove(this.predicted, inp, false);
      this.stats.inputsSent++;
      this.send('server', { inputs: this.p.redundancy ? this.pending.slice(-MAX_REDUNDANT) : [inp] });
    }

    // server tick
    this.serverAcc += FRAME_MS;
    while (this.serverAcc >= TICK_MS) {
      this.serverAcc -= TICK_MS;
      this.serverTick++;
      this.send('client', { snap: { tick: this.serverTick, player: { ...this.serverPlayer }, bot: botAt(this.serverTick), lastInputSeq: this.highestSeq } });
    }

    // render
    this.renderOwn = this.p.prediction ? this.predicted : this.latestServerPlayer;
    if (dir.dx !== this.lastDir.dx || dir.dy !== this.lastDir.dy) {
      this.dirChangedAt = (dir.dx || dir.dy) ? this.t : null;
      this.lastDir = { ...dir };
    }
    if (this.dirChangedAt !== null) {
      const vx = this.renderOwn.x - this.lastOwn.x, vy = this.renderOwn.y - this.lastOwn.y;
      const len = Math.hypot(dir.dx, dir.dy) || 1;
      if ((vx * dir.dx + vy * dir.dy) / len > 0.5) {
        this.delays.push(this.t - this.dirChangedAt - FRAME_MS);
        this.dirChangedAt = null;
      }
    }
    this.lastOwn = { ...this.renderOwn };
    const bot = this.p.interpolation ? this.interpolatedBot() : this.snaps.length ? this.snaps[this.snaps.length - 1].bot : this.renderBot;
    if (this.lastRenderBot && this.snaps.length > INTERP_TICKS + 2) {
      const moved = Math.hypot(bot.x - this.lastRenderBot.x, bot.y - this.lastRenderBot.y);
      const ideal = 0.06 * 90 * (FRAME_MS / TICK_MS);
      this.stats.frames++;
      if (Math.abs(moved - ideal) > ideal * 0.6) this.stats.stutterFrames++;
    }
    this.lastRenderBot = { ...bot };
    this.renderBot = bot;
  }

  private onServerPacket(pk: Packet) {
    // Each input is applied exactly once, in seq order (ADR 0002).
    for (const inp of [...(pk.inputs ?? [])].sort((a, b) => a.seq - b.seq)) {
      if (inp.seq <= this.highestSeq) continue;
      this.serverPlayer = stepMove(this.serverPlayer, inp, this.p.serverOnlyRule);
      this.highestSeq = inp.seq;
      this.stats.inputsApplied++;
    }
  }

  private onClientPacket(pk: Packet) {
    const s = pk.snap!;
    if (this.snaps.length && s.tick <= this.snaps[this.snaps.length - 1].tick) return; // older than what we have
    this.snaps.push({ ...s, receivedAt: this.t });
    if (this.snaps.length > 40) this.snaps.shift();
    this.latestServerPlayer = s.player;
    this.pending = this.pending.filter((i) => i.seq > s.lastInputSeq);
    if (!this.p.prediction) return;
    let corrected: Vec;
    if (this.p.reconciliation) {
      corrected = { ...s.player };
      for (const i of this.pending) corrected = stepMove(corrected, i, false);
    } else corrected = { ...s.player }; // naive: snap to the (old) server position
    const err = Math.hypot(corrected.x - this.predicted.x, corrected.y - this.predicted.y);
    this.lastCorrection = err;
    this.stats.corrections.push(err);
    this.predicted = corrected;
  }

  private interpolatedBot(): Vec {
    if (this.snaps.length < 2) return this.renderBot;
    const last = this.snaps[this.snaps.length - 1];
    // The interpolation clock runs on real time and is gently pulled towards (newest tick - 3).
    const target = last.tick + (this.t - last.receivedAt) / TICK_MS - INTERP_TICKS;
    if (this.interpClock === null || Math.abs(target - this.interpClock) > 6) this.interpClock = target;
    else this.interpClock += FRAME_MS / TICK_MS + (target - this.interpClock) * 0.02;
    const renderTick = this.interpClock;
    for (let i = this.snaps.length - 1; i > 0; i--) {
      const a = this.snaps[i - 1], b = this.snaps[i];
      if (a.tick <= renderTick && renderTick <= b.tick) {
        const k = (renderTick - a.tick) / (b.tick - a.tick); // bridges a lost snapshot too
        return { x: a.bot.x + (b.bot.x - a.bot.x) * k, y: a.bot.y + (b.bot.y - a.bot.y) * k };
      }
    }
    return renderTick > last.tick ? last.bot : this.snaps[0].bot; // no extrapolation
  }

  /** Mean measured delay between changing direction and seeing the own player move that way. */
  inputDelayMs(): number {
    if (!this.delays.length) return 0;
    return Math.max(0, Math.round(this.delays.reduce((a, b) => a + b, 0) / this.delays.length));
  }
}

/** Autopilot: a fixed path through the mud so every run is comparable. */
export function autopilot(frame: number): { dx: number; dy: number } {
  const phase = Math.floor(frame / 45) % 6;
  return [{ dx: 1, dy: 0 }, { dx: 1, dy: 0 }, { dx: 0, dy: 1 }, { dx: -1, dy: 0 }, { dx: -1, dy: 0 }, { dx: 0, dy: -1 }][phase];
}

export interface NetReport { meanCorrection: number; maxCorrection: number; stutter: number; inputDelayMs: number; finalError: number; lossSeen: number }

export function runHeadless(p: NetParams, frames = 480): NetReport {
  const sim = new NetSim(p);
  for (let f = 0; f < frames; f++) sim.frame(autopilot(f));
  // settle: stop moving and let the last packets arrive
  for (let f = 0; f < 60; f++) sim.frame({ dx: 0, dy: 0 });
  const c = sim.stats.corrections;
  const own = p.prediction ? sim.predicted : sim.latestServerPlayer;
  return {
    meanCorrection: c.length ? c.reduce((a, b) => a + b, 0) / c.length : 0,
    maxCorrection: c.length ? Math.max(...c) : 0,
    stutter: sim.stats.frames ? sim.stats.stutterFrames / sim.stats.frames : 0,
    inputDelayMs: sim.inputDelayMs(),
    finalError: Math.hypot(own.x - sim.serverPlayer.x, own.y - sim.serverPlayer.y),
    lossSeen: sim.stats.packetsLost,
  };
}

export function smoothEnough(r: NetReport): boolean {
  return r.inputDelayMs < 20 && r.meanCorrection < 1 && r.stutter < 0.1 && r.finalError < 2;
}

// ---------------------------------------------------------------- seq / ack helpers
/** a is newer than b for 16-bit sequence numbers with wraparound. */
export function seqGreater(a: number, b: number): boolean {
  return (a > b && a - b <= 32768) || (a < b && b - a > 32768);
}

/** Packets acknowledged by (ack, ack_bits): bit n means packet (ack - n) was received. */
export function ackedSeqs(ack: number, bits: number): number[] {
  const out: number[] = [];
  for (let n = 0; n < 32; n++) if ((bits >>> n) & 1) out.push((ack - n + 65536) % 65536);
  return out;
}
