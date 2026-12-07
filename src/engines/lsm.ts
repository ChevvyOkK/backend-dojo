// A small LSM-tree modelled on StrataDB: WAL with CRC-32C records, memtable, SSTables with Bloom filters,
// tiered compaction, MANIFEST with log_number, fsync policies and crash recovery with prefix semantics.
// Sizes are tiny on purpose (a memtable of a few entries) so every mechanism is visible.

// ---------------------------------------------------------------- CRC-32C (Castagnoli)
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0x82f63b78 : c >>> 1;
    t[i] = c >>> 0;
  }
  return t;
})();

export function crc32c(bytes: Uint8Array | number[]): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const enc = new TextEncoder();
const dec = new TextDecoder();

// ---------------------------------------------------------------- WAL records
export const WAL_HEADER = 8;
export const WAL_MAX_PAYLOAD = 64;

export interface Entry { key: string; value: string | null } // null = tombstone

export function encodeEntry(e: Entry): number[] {
  const k = [...enc.encode(e.key)];
  const v = e.value === null ? [] : [...enc.encode(e.value)];
  return [e.value === null ? 0 : 1, k.length, ...k, v.length, ...v];
}

export function decodeEntry(p: number[]): Entry | null {
  if (p.length < 3) return null;
  const type = p[0];
  const kl = p[1];
  if (2 + kl + 1 > p.length) return null;
  const key = dec.decode(new Uint8Array(p.slice(2, 2 + kl)));
  const vl = p[2 + kl];
  if (3 + kl + vl !== p.length || (type !== 0 && type !== 1)) return null;
  return { key, value: type === 0 ? null : dec.decode(new Uint8Array(p.slice(3 + kl))) };
}

const u32le = (n: number) => [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff];
const readU32 = (b: number[], at: number) => (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24)) >>> 0;

/** crc32c u32 | length u32 | payload, where the CRC covers the 4 length bytes and the payload. */
export function encodeRecord(e: Entry): number[] {
  const payload = encodeEntry(e);
  const lenBytes = u32le(payload.length);
  const crc = crc32c([...lenBytes, ...payload]);
  return [...u32le(crc), ...lenBytes, ...payload];
}

export interface ReplayResult {
  entries: Entry[];
  records: { offset: number; size: number }[];
  stoppedAt: number | null;
  reason: string | null;
}

/** Replays a log; stops at the first truncated, oversized or corrupt record (prefix semantics). */
export function replayWal(bytes: number[]): ReplayResult {
  const entries: Entry[] = [];
  const records: { offset: number; size: number }[] = [];
  let pos = 0;
  while (pos < bytes.length) {
    if (bytes.length - pos < WAL_HEADER) return { entries, records, stoppedAt: pos, reason: 'обрезанный заголовок' };
    const stored = readU32(bytes, pos);
    const len = readU32(bytes, pos + 4);
    if (len > WAL_MAX_PAYLOAD) return { entries, records, stoppedAt: pos, reason: `длина ${len} больше максимума: запись не читаем и память не выделяем` };
    if (bytes.length - pos - WAL_HEADER < len) return { entries, records, stoppedAt: pos, reason: 'обрезанный payload (рваный хвост)' };
    if (crc32c(bytes.slice(pos + 4, pos + WAL_HEADER + len)) !== stored) return { entries, records, stoppedAt: pos, reason: 'CRC не совпал' };
    const e = decodeEntry(bytes.slice(pos + WAL_HEADER, pos + WAL_HEADER + len));
    if (!e) return { entries, records, stoppedAt: pos, reason: 'CRC верный, но запись не разбирается: Corruption' };
    entries.push(e);
    records.push({ offset: pos, size: WAL_HEADER + len });
    pos += WAL_HEADER + len;
  }
  return { entries, records, stoppedAt: null, reason: null };
}

// ---------------------------------------------------------------- Bloom filter
export interface Bloom { bits: Uint8Array; m: number; k: number }

function hash32(s: string): number {
  // FNV-1a over UTF-8, then a final avalanche.
  let h = 0x811c9dc5;
  for (const b of enc.encode(s)) { h ^= b; h = Math.imul(h, 0x01000193); }
  h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b); h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16;
  return h >>> 0;
}

export function bloomK(bitsPerKey: number): number {
  return Math.max(1, Math.min(30, Math.round(bitsPerKey * 0.69))); // k = ln2 × bits/key
}

/** Double hashing: positions h + i·delta (delta = h rotated by 17, as in LevelDB). */
function positions(key: string, m: number, k: number): number[] {
  let h = hash32(key);
  const delta = ((h >>> 17) | (h << 15)) >>> 0;
  const out: number[] = [];
  for (let i = 0; i < k; i++) { out.push(h % m); h = (h + delta) >>> 0; }
  return out;
}

export function buildBloom(keys: string[], bitsPerKey: number): Bloom {
  const m = Math.max(8, keys.length * bitsPerKey);
  const k = bloomK(bitsPerKey);
  const bits = new Uint8Array(m);
  for (const key of keys) for (const p of positions(key, m, k)) bits[p] = 1;
  return { bits, m, k };
}

export function bloomMayContain(b: Bloom, key: string): boolean {
  return positions(key, b.m, b.k).every((p) => b.bits[p] === 1);
}

export function bloomPositions(b: Bloom, key: string): number[] {
  return positions(key, b.m, b.k);
}

export function theoreticalFp(bitsPerKey: number): number {
  const k = bloomK(bitsPerKey);
  return Math.pow(1 - Math.exp(-k / bitsPerKey), k);
}

// ---------------------------------------------------------------- the store
export type SyncPolicy = 'always' | 'interval' | 'never';
export interface SSTable { id: number; tier: number; entries: Entry[]; bloom: Bloom }
export interface LsmOptions { memtableLimit: number; compactionTrigger: number; bitsPerKey: number; sync: SyncPolicy; intervalEvery: number }
export const DEFAULT_LSM: LsmOptions = { memtableLimit: 4, compactionTrigger: 3, bitsPerKey: 10, sync: 'always', intervalEvery: 3 };

export type LsmEvent = { kind: 'flush'; table: number } | { kind: 'compact'; from: number[]; to: number; tier: number; droppedTombstones: number } | { kind: 'fsync' };

export interface GetStep { where: string; result: 'skip' | 'miss' | 'hit' | 'tombstone' | 'false-positive' | 'maybe'; detail: string }

export class Lsm {
  memtable = new Map<string, string | null>();
  wal: number[] = [];
  syncedLen = 0;
  logNumber = 1;
  tables: SSTable[] = []; // newest first
  manifest = { logNumber: 1, tables: [] as number[] };
  acked: { key: string; value: string | null; seq: number }[] = [];
  events: LsmEvent[] = [];
  nextTable = 1;
  writesSinceSync = 0;
  crashed = false;
  constructor(public opts: LsmOptions = { ...DEFAULT_LSM }) {}

  private writeRecord(e: Entry) {
    this.wal.push(...encodeRecord(e));
    this.writesSinceSync++;
    const sync = this.opts.sync === 'always' || (this.opts.sync === 'interval' && this.writesSinceSync >= this.opts.intervalEvery);
    if (sync) { this.syncedLen = this.wal.length; this.writesSinceSync = 0; this.events.push({ kind: 'fsync' }); }
  }

  put(key: string, value: string | null): void {
    if (this.crashed) throw new Error('база упала: сначала восстановление (open)');
    if (!key || enc.encode(key).length > 24 || (value !== null && enc.encode(value).length > 24)) throw new Error('ключ и значение: 1–24 байта');
    this.writeRecord({ key, value });
    this.memtable.set(key, value);
    this.acked.push({ key, value, seq: this.acked.length });
    if (this.memtable.size >= this.opts.memtableLimit) this.flush();
  }

  delete(key: string): void { this.put(key, null); }

  /** memtable → SSTable tier 0 (tmp, fsync, rename), new MANIFEST, fresh log; then compaction. */
  flush(): void {
    if (this.memtable.size === 0) return;
    const entries = [...this.memtable.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([key, value]) => ({ key, value }));
    const t: SSTable = { id: this.nextTable++, tier: 0, entries, bloom: buildBloom(entries.map((e) => e.key), this.opts.bitsPerKey) };
    this.tables.unshift(t);
    this.memtable.clear();
    this.logNumber++;
    this.wal = [];
    this.syncedLen = 0;
    this.writesSinceSync = 0;
    this.events.push({ kind: 'flush', table: t.id });
    this.compact();
    this.writeManifest();
  }

  private writeManifest() {
    this.manifest = { logNumber: this.logNumber, tables: this.tables.map((t) => t.id) };
  }

  /** Tiered: N adjacent tables of the same tier merge into one table of the next tier. */
  compact(): void {
    const n = this.opts.compactionTrigger;
    if (n < 2) return;
    for (let changed = true; changed;) {
      changed = false;
      for (let i = 0; i + n <= this.tables.length; i++) {
        const run = this.tables.slice(i, i + n);
        if (!run.every((t) => t.tier === run[0].tier)) continue;
        const merged = new Map<string, string | null>();
        for (let j = run.length - 1; j >= 0; j--) for (const e of run[j].entries) merged.set(e.key, e.value); // newer overwrite older
        const bottom = i + n === this.tables.length; // nothing older below: tombstones can go
        let dropped = 0;
        const entries: Entry[] = [];
        for (const [key, value] of [...merged.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
          if (value === null && bottom) { dropped++; continue; }
          entries.push({ key, value });
        }
        const t: SSTable = { id: this.nextTable++, tier: run[0].tier + 1, entries, bloom: buildBloom(entries.map((e) => e.key), this.opts.bitsPerKey) };
        this.tables.splice(i, n, t);
        this.events.push({ kind: 'compact', from: run.map((r) => r.id), to: t.id, tier: t.tier, droppedTombstones: dropped });
        changed = true;
        break;
      }
    }
  }

  get(key: string): { value: string | null; trace: GetStep[] } {
    const trace: GetStep[] = [];
    if (this.memtable.has(key)) {
      const v = this.memtable.get(key)!;
      trace.push({ where: 'memtable', result: v === null ? 'tombstone' : 'hit', detail: v === null ? 'tombstone: ключ удалён' : `найдено: ${v}` });
      return { value: v, trace };
    }
    trace.push({ where: 'memtable', result: 'miss', detail: 'нет' });
    for (const t of this.tables) {
      if (!bloomMayContain(t.bloom, key)) {
        trace.push({ where: `SST #${t.id} (tier ${t.tier})`, result: 'skip', detail: 'Bloom: точно нет, таблицу не читаем' });
        continue;
      }
      const e = t.entries.find((x) => x.key === key);
      if (!e) {
        trace.push({ where: `SST #${t.id} (tier ${t.tier})`, result: 'false-positive', detail: 'Bloom: «может быть», прочитали блок, а ключа нет: ложное срабатывание' });
        continue;
      }
      trace.push({ where: `SST #${t.id} (tier ${t.tier})`, result: e.value === null ? 'tombstone' : 'hit', detail: e.value === null ? 'tombstone: ключ удалён, старые таблицы не смотрим' : `найдено: ${e.value}` });
      return { value: e.value, trace };
    }
    return { value: null, trace };
  }

  /** Writes part of a record and dies. kind = process: page cache survives; power: only fsynced bytes survive. */
  crash(kind: 'process' | 'power', tornKey = 'inflight', rnd: () => number = Math.random): { tornBytes: number; lostBytes: number } {
    const rec = encodeRecord({ key: tornKey, value: 'x' });
    const cut = 1 + Math.floor(rnd() * (rec.length - 1)); // never the whole record
    this.wal.push(...rec.slice(0, cut));
    let lost = 0;
    if (kind === 'power') {
      lost = this.wal.length - this.syncedLen;
      this.wal = this.wal.slice(0, this.syncedLen);
    }
    this.memtable.clear(); // memory is gone
    this.crashed = true;
    return { tornBytes: kind === 'power' ? 0 : cut, lostBytes: lost };
  }

  /** open(): replay the current log into the memtable, rewrite it without the torn tail. */
  recover(): ReplayResult & { missingAcked: { key: string; value: string | null }[] } {
    const r = replayWal(this.wal);
    this.memtable.clear();
    for (const e of r.entries) this.memtable.set(e.key, e.value);
    this.wal = r.entries.flatMap((e) => encodeRecord(e));
    this.syncedLen = this.wal.length;
    this.crashed = false;
    // Which acknowledged writes are not visible any more?
    const latest = new Map<string, string | null>();
    for (const a of this.acked) latest.set(a.key, a.value);
    const missing: { key: string; value: string | null }[] = [];
    for (const [key, value] of latest) if (this.get(key).value !== value) missing.push({ key, value });
    // The acked list now reflects what survived.
    this.acked = [...latest.entries()].filter(([k]) => !missing.some((m) => m.key === k)).map(([key, value], seq) => ({ key, value, seq }));
    return { ...r, missingAcked: missing };
  }

  /** Measures the false-positive rate over all tables with keys that were never written. */
  falsePositiveRate(samples = 1000): { probes: number; fps: number; rate: number } {
    let probes = 0, fps = 0;
    for (const t of this.tables) {
      const present = new Set(t.entries.map((e) => e.key));
      for (let i = 0; i < samples; i++) {
        const key = `absent-${t.id}-${i}`;
        if (present.has(key)) continue;
        probes++;
        if (bloomMayContain(t.bloom, key)) fps++;
      }
    }
    return { probes, fps, rate: probes ? fps / probes : 0 };
  }
}
