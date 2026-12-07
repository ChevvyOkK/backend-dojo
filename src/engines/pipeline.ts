// Discrete-time model of the HookFlow delivery pipeline:
//   API → Postgres (messages + outbox) → relay → RabbitMQ delivery.q → worker → receiver
// with TTL retry queues (dead-lettered back into delivery.q), a dead-letter queue and fault injection.
// One tick is "a moment"; retry tiers are compressed versions of 5s, 5m, 30m, 2h, 5h, 10h.
//
// The point of the model: show which mechanism closes which window. Each fault below corresponds to a
// row of the failure table in HookFlow's interview notes.

export interface Mechanisms {
  outbox: boolean;
  confirms: boolean;
  ackAfterCommit: boolean;
  statusCheck: boolean;
  idempotentReceiver: boolean;
  retries: boolean;
  jitter: JitterMode;
  dlq: boolean;
}

/**
 * none: every retry of a tier waits exactly the tier delay.
 * expiration: HookFlow's choice (ADR 0004): one queue per tier, per-message expiration = base × (0.8..1.0).
 *   RabbitMQ only expires the head of a queue, so a message waits for the one in front of it.
 * queues: ADR 0004's option 2: several queues per tier with fixed TTLs (0.8, 0.85 … 1.0 × base);
 *   each queue is strictly FIFO in expiry order, so there is no head-of-line wait.
 */
export type JitterMode = 'none' | 'expiration' | 'queues';
export const JITTER_MODES: { id: JitterMode; title: string }[] = [
  { id: 'none', title: 'без jitter' },
  { id: 'expiration', title: 'expiration на сообщении' },
  { id: 'queues', title: 'несколько очередей на уровень' },
];
const SUBQUEUE_FACTORS = [0.8, 0.85, 0.9, 0.95, 1.0];

export const MECHANISMS: { id: Exclude<keyof Mechanisms, 'jitter'>; title: string; text: string }[] = [
  { id: 'outbox', title: 'Transactional outbox', text: 'Событие и строка outbox пишутся одной транзакцией; в брокер публикует relay, а не API.' },
  { id: 'confirms', title: 'Publisher confirms', text: 'Публикация считается успешной только после подтверждения брокера.' },
  { id: 'ackAfterCommit', title: 'Ack после COMMIT', text: 'Воркер подтверждает сообщение только после записи результата.' },
  { id: 'statusCheck', title: 'Проверка статуса доставки', text: 'Воркер берёт доставку FOR UPDATE и работает, только если она ещё pending.' },
  { id: 'idempotentReceiver', title: 'Идемпотентный получатель', text: 'Получатель дедуплицирует по webhook-id, одинаковому во всех попытках.' },
  { id: 'retries', title: 'Ретраи через TTL-очереди', text: '7 попыток: сразу + 6 ретраев через очереди с TTL и DLX обратно в delivery.q.' },
  { id: 'dlq', title: 'Dead-letter queue', text: 'После последней попытки сообщение уходит в dead.q, где его видно и можно повторить.' },
];

export interface Faults {
  /** Broker unavailable in [from, to). */
  brokerDown?: [number, number];
  /** API process dies between COMMIT and publish (matters only without outbox). */
  apiCrashAfterCommit?: number[];
  /** Relay got the broker's confirm and died before COMMIT: the row is published again. */
  relayCrashAfterConfirm?: number[];
  /** Worker dies after taking the message, before sending HTTP. */
  workerCrashBeforeSend?: number[];
  /** Worker dies after the receiver answered 200, before recording the attempt and acking. */
  workerCrashAfterSend?: number[];
  /** Broker redelivers a message that was already processed (e.g. the ack was lost with the channel). */
  duplicateDelivery?: number[];
  /** Receiver answers 500 to everything in [from, to). */
  receiverDown?: [number, number];
  /** These messages' endpoint always answers 500. */
  brokenEndpoint?: number[];
}

export interface Level {
  id: string;
  title: string;
  story: string;
  arrivals: number[]; // tick of arrival for each message id (index)
  faults: Faults;
  peakLimit?: number;
}

const burst = (n: number, perTick: number, start = 1) => Array.from({ length: n }, (_, i) => start + Math.floor(i / perTick));

export const LEVELS: Level[] = [
  {
    id: 'broker', title: 'Брокер лёг',
    story: 'RabbitMQ недоступен с 3-го по 25-й тик, а клиенты продолжают слать события и получают 201.',
    arrivals: burst(10, 1, 1),
    faults: { brokerDown: [3, 25] },
  },
  {
    id: 'crash', title: 'Воркер упал',
    story: 'Воркер падает на сообщении #3 до отправки и на сообщении #6 после ответа получателя, но до ack. Сообщение #8 брокер доставляет повторно.',
    arrivals: burst(10, 1, 1),
    faults: { workerCrashBeforeSend: [3], workerCrashAfterSend: [6], duplicateDelivery: [8] },
  },
  {
    id: 'receiver', title: 'Получатель 500',
    story: 'Всплеск из 30 событий, получатель лежит до 60-го тика, а endpoint сообщения #5 сломан навсегда. Пик запросов после восстановления не должен превышать 7 за тик.',
    arrivals: burst(30, 10, 1),
    faults: { receiverDown: [0, 60], brokenEndpoint: [5] },
    peakLimit: 7,
  },
  {
    id: 'chaos', title: 'Хаос',
    story: 'Всё сразу: брокер лежит, API падает после COMMIT, relay падает после confirm, воркер падает дважды, брокер дублирует, получатель лежит, один endpoint сломан.',
    arrivals: burst(30, 10, 1),
    faults: {
      brokerDown: [2, 20], apiCrashAfterCommit: [1], relayCrashAfterConfirm: [12], workerCrashBeforeSend: [3],
      workerCrashAfterSend: [6], duplicateDelivery: [8], receiverDown: [0, 70], brokenEndpoint: [5],
    },
    peakLimit: 7,
  },
];

export const TIERS = [10, 20, 40, 80, 120, 160];
export const TIER_LABELS = ['5s', '5m', '30m', '2h', '5h', '10h'];
export const MAX_ATTEMPTS = TIERS.length + 1;
const JITTER_FRACTION = 0.2;
const WORKER_PER_TICK = 12;
const MAX_TICKS = 1200;

type DeliveryStatus = 'pending' | 'delivered' | 'failed';
interface QMsg { id: number; tag: number }
interface RetryMsg { id: number; due: number; deadline: number }

export interface Frame {
  tick: number;
  brokerUp: boolean;
  receiverUp: boolean;
  outbox: number;
  queue: number;
  retry: number;
  dlq: number;
  effects: number;
  requests: number;
  events: PipeEvent[];
}

export type Edge = 'api-db' | 'api-broker' | 'db-relay' | 'relay-broker' | 'broker-worker' | 'worker-receiver' | 'worker-retry' | 'retry-broker' | 'worker-dlq';
export interface PipeEvent { edge?: Edge; text: string; kind: 'ok' | 'bad' | 'warn' | 'info'; id?: number }

export interface Result {
  frames: Frame[];
  accepted: number;
  delivered: number;
  lost: number;
  lostIds: number[];
  duplicates: number;
  dupIds: number[];
  inDlq: number;
  peakAfterRecovery: number;
  maxLatenessTicks: number;
  ticks: number;
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function simulate(m: Mechanisms, level: Level, seed = 7): Result {
  const f = level.faults;
  const rnd = mulberry32(seed);
  const has = (list: number[] | undefined, id: number) => !!list?.includes(id);
  const inWin = (w: [number, number] | undefined, t: number) => !!w && t >= w[0] && t < w[1];
  const n = level.arrivals.length;

  const status: DeliveryStatus[] = Array(n).fill('pending');
  const attempts: number[] = Array(n).fill(0);
  const effects: number[] = Array(n).fill(0);
  const seen = new Set<number>();
  const outbox: number[] = []; // unpublished ids
  const queue: QMsg[] = [];
  const retryQs: RetryMsg[][][] = TIERS.map(() => SUBQUEUE_FACTORS.map(() => []));
  const dlq: number[] = [];
  const firedOnce = new Set<string>();
  const once = (key: string) => (firedOnce.has(key) ? false : (firedOnce.add(key), true));
  let tag = 0;
  let maxLateness = 0;
  const frames: Frame[] = [];
  const recoverAt = f.receiverDown ? f.receiverDown[1] : 0;
  let peak = 0;

  const publish = (t: number, id: number): boolean => {
    if (inWin(f.brokerDown, t)) return false;
    queue.push({ id, tag: ++tag });
    return true;
  };

  let t = 0;
  for (; t < MAX_TICKS; t++) {
    const ev: PipeEvent[] = [];
    const brokerUp = !inWin(f.brokerDown, t);
    const receiverUp = !inWin(f.receiverDown, t);
    let requests = 0;

    // 1. API accepts events arriving now.
    level.arrivals.forEach((at, id) => {
      if (at !== t) return;
      if (m.outbox) {
        outbox.push(id);
        ev.push({ edge: 'api-db', text: `#${id}: 201, сообщение и outbox в одной транзакции`, kind: 'ok', id });
        return;
      }
      ev.push({ edge: 'api-db', text: `#${id}: COMMIT, ответ 201`, kind: 'info', id });
      if (has(f.apiCrashAfterCommit, id)) {
        ev.push({ text: `#${id}: API упал между COMMIT и publish, событие потеряно`, kind: 'bad', id });
        return;
      }
      if (!brokerUp) {
        ev.push({ edge: 'api-broker', text: m.confirms ? `#${id}: publish → ошибка, брокер недоступен (201 уже отдан)` : `#${id}: publish в никуда, без confirms никто не заметил`, kind: 'bad', id });
        return;
      }
      publish(t, id);
      ev.push({ edge: 'api-broker', text: `#${id}: опубликовано из обработчика`, kind: 'info', id });
    });

    // 2. Relay: one transaction per batch.
    if (m.outbox && outbox.length) {
      const batch = outbox.splice(0, 100);
      if (!brokerUp && m.confirms) {
        outbox.unshift(...batch);
        ev.push({ edge: 'db-relay', text: `relay: брокер не подтвердил, ROLLBACK, ${batch.length} строк остаются в outbox`, kind: 'warn' });
      } else {
        for (const id of batch) {
          if (!brokerUp) {
            ev.push({ edge: 'relay-broker', text: `#${id}: relay опубликовал без confirms в лежащий брокер и поставил published_at`, kind: 'bad', id });
            continue;
          }
          publish(t, id);
          if (has(f.relayCrashAfterConfirm, id) && once(`relay-${id}`)) {
            outbox.push(id); // COMMIT never happened, the row is visible again
            ev.push({ edge: 'relay-broker', text: `#${id}: confirm получен, relay упал до COMMIT, строка будет опубликована снова`, kind: 'warn', id });
          } else ev.push({ edge: 'relay-broker', text: `#${id}: опубликовано${m.confirms ? ', confirm' : ''}, published_at`, kind: 'ok', id });
        }
      }
    }

    // 3. Retry queues live in the broker; RabbitMQ expires messages only at the head of a queue.
    if (brokerUp) {
      retryQs.forEach((subs, ti) => subs.forEach((q) => {
        while (q.length && q[0].due <= t) {
          const r = q.shift()!;
          maxLateness = Math.max(maxLateness, t - r.deadline);
          queue.push({ id: r.id, tag: ++tag });
          ev.push({ edge: 'retry-broker', text: `#${r.id}: TTL ${TIER_LABELS[ti]} истёк → DLX → delivery.q${t > r.deadline ? ` (опоздание ${t - r.deadline}: ждал голову очереди)` : ''}`, kind: 'info', id: r.id });
        }
      }));
    }

    // 4. Worker.
    if (brokerUp) {
      const take = queue.splice(0, WORKER_PER_TICK);
      for (const msg of take) {
        const id = msg.id;
        let acked = !m.ackAfterCommit; // auto-ack: acknowledged on receipt
        const requeue = () => queue.push({ id, tag: ++tag });
        if (m.statusCheck && status[id] !== 'pending') {
          ev.push({ edge: 'broker-worker', text: `#${id}: доставка уже ${status[id] === 'delivered' ? 'delivered' : 'failed'}, пропуск (stale), ack`, kind: 'ok', id });
          continue;
        }
        if (has(f.workerCrashBeforeSend, id) && once(`wbs-${id}`)) {
          if (acked) ev.push({ edge: 'broker-worker', text: `#${id}: воркер упал до отправки; ack уже был (auto-ack), сообщение пропало`, kind: 'bad', id });
          else { requeue(); ev.push({ edge: 'broker-worker', text: `#${id}: воркер упал до отправки; без ack брокер вернул сообщение в очередь`, kind: 'warn', id }); }
          continue;
        }
        // HTTP request to the receiver.
        requests++;
        const ok = receiverUp && !has(f.brokenEndpoint, id);
        if (ok) {
          const dup = effects[id] > 0 || seen.has(id);
          if (m.idempotentReceiver && seen.has(id)) {
            ev.push({ edge: 'worker-receiver', text: `#${id}: получатель уже видел этот webhook-id, 200 без повторного эффекта`, kind: 'ok', id });
          } else {
            effects[id]++;
            seen.add(id);
            ev.push({ edge: 'worker-receiver', text: dup ? `#${id}: ПОВТОРНАЯ обработка у получателя (дубль)` : `#${id}: получатель обработал, 200`, kind: dup ? 'bad' : 'ok', id });
          }
        } else ev.push({ edge: 'worker-receiver', text: `#${id}: получатель ответил 500`, kind: 'warn', id });

        if (ok && has(f.workerCrashAfterSend, id) && once(`was-${id}`)) {
          if (acked) ev.push({ text: `#${id}: воркер упал после 200 до записи попытки; ack уже был`, kind: 'warn', id });
          else { requeue(); ev.push({ edge: 'broker-worker', text: `#${id}: воркер упал после 200 до записи попытки и ack → повторная доставка`, kind: 'warn', id }); }
          continue;
        }
        attempts[id]++;
        if (ok) {
          status[id] = 'delivered';
          acked = true;
          if (has(f.duplicateDelivery, id) && once(`dup-${id}`)) {
            requeue();
            ev.push({ text: `#${id}: ack потерялся вместе с каналом, брокер доставит ещё раз`, kind: 'warn', id });
          }
          continue;
        }
        // failed attempt
        if (m.retries && attempts[id] < MAX_ATTEMPTS) {
          const ti = attempts[id] - 1;
          const base = TIERS[ti];
          let exp = base;
          let sub = SUBQUEUE_FACTORS.length - 1;
          if (m.jitter === 'expiration') exp = Math.max(1, Math.round(base * (1 - JITTER_FRACTION * rnd())));
          if (m.jitter === 'queues') {
            sub = Math.floor(rnd() * SUBQUEUE_FACTORS.length);
            exp = Math.max(1, Math.round(base * SUBQUEUE_FACTORS[sub]));
          }
          retryQs[ti][sub].push({ id, due: t + exp, deadline: t + exp });
          ev.push({ edge: 'worker-retry', text: `#${id}: попытка ${attempts[id]} не удалась → delivery.retry.${TIER_LABELS[ti]} (${exp} тиков)`, kind: 'info', id });
        } else {
          status[id] = 'failed';
          if (m.dlq) {
            dlq.push(id);
            ev.push({ edge: 'worker-dlq', text: `#${id}: ${attempts[id]} попыток, status=failed → dead.q`, kind: 'warn', id });
          } else ev.push({ text: `#${id}: ${m.retries ? 'попытки кончились' : 'ретраев нет'}, сообщение выброшено`, kind: 'bad', id });
        }
      }
    }

    if (t >= recoverAt && f.receiverDown) peak = Math.max(peak, requests);
    frames.push({
      tick: t, brokerUp, receiverUp, outbox: outbox.length, queue: queue.length,
      retry: retryQs.flat().reduce((s, q) => s + q.length, 0), dlq: dlq.length,
      effects: effects.reduce((s, x) => s + (x > 0 ? 1 : 0), 0), requests, events: ev,
    });

    const lastArrival = Math.max(...level.arrivals);
    const idle = outbox.length === 0 && queue.length === 0 && retryQs.flat().every((q) => q.length === 0);
    if (t > lastArrival && idle && !inWin(f.brokerDown, t) && t > (f.brokerDown?.[1] ?? 0)) break;
  }

  const lostIds: number[] = [];
  const dupIds: number[] = [];
  for (let id = 0; id < n; id++) {
    if (effects[id] === 0 && !dlq.includes(id)) lostIds.push(id);
    if (effects[id] > 1) dupIds.push(id);
  }
  return {
    frames,
    accepted: n,
    delivered: effects.filter((x) => x > 0).length,
    lost: lostIds.length,
    lostIds,
    duplicates: effects.reduce((s, x) => s + Math.max(0, x - 1), 0),
    dupIds,
    inDlq: dlq.length,
    peakAfterRecovery: peak,
    maxLatenessTicks: maxLateness,
    ticks: t,
  };
}

export function passes(level: Level, r: Result): boolean {
  return r.lost === 0 && r.duplicates === 0 && (level.peakLimit === undefined || r.peakAfterRecovery <= level.peakLimit);
}

export const ALL_ON: Mechanisms = { outbox: true, confirms: true, ackAfterCommit: true, statusCheck: true, idempotentReceiver: true, retries: true, jitter: 'queues', dlq: true };
export const ALL_OFF: Mechanisms = { outbox: false, confirms: false, ackAfterCommit: false, statusCheck: false, idempotentReceiver: false, retries: false, jitter: 'none', dlq: false };
