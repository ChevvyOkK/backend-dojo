import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { ALL_OFF, JITTER_MODES, LEVELS, MECHANISMS, passes, simulate, TIERS, TIER_LABELS, type Edge, type Frame, type JitterMode, type Mechanisms, type Result } from '../engines/pipeline';
import { BossQuiz, ChallengeList, GhLink, RealData, Seg, Tabs, Theory, ZoneHeader, win } from '../ui/common';
import { unlock, awardXp } from '../core/game';
import { play } from '../core/sound';

export function HookFlowZone() {
  const [tab, setTab] = useState<'sim' | 'theory' | 'goals' | 'boss'>('sim');
  return (
    <div>
      <ZoneHeader zone="hookflow" />
      <Tabs tabs={[{ id: 'sim', label: 'Конвейер' }, { id: 'theory', label: 'Гарантии доставки' }, { id: 'goals', label: 'Испытания' }, { id: 'boss', label: 'Босс' }]} value={tab} onChange={setTab} />
      {tab === 'sim' && <Factory />}
      {tab === 'theory' && <DeliveryTheory />}
      {tab === 'goals' && <ChallengeList zone="hookflow" />}
      {tab === 'boss' && <BossQuiz zone="hookflow" />}
    </div>
  );
}

const EDGE_PATHS: Record<Edge, string> = {
  'api-db': 'M70,48 L148,48',
  'db-relay': 'M212,48 L288,48',
  'relay-broker': 'M318,70 L318,138',
  'api-broker': 'M44,72 Q160,118 282,150',
  'broker-worker': 'M282,178 L206,178',
  'worker-receiver': 'M146,178 L72,178',
  'worker-retry': 'M196,198 Q240,232 290,206',
  'retry-broker': 'M346,206 Q372,178 346,150',
  'worker-dlq': 'M186,200 Q250,252 300,228',
};

function Diagram({ frame, m }: { frame: Frame | null; m: Mechanisms }) {
  const f = frame;
  const brokerDown = f ? !f.brokerUp : false;
  const recvDown = f ? !f.receiverUp : false;
  const edges = new Map<Edge, 'ok' | 'bad' | 'warn' | 'info'>();
  f?.events.forEach((e) => { if (e.edge && !edges.has(e.edge)) edges.set(e.edge, e.kind); });
  const color = { ok: '#39d0a3', bad: '#ff6b8b', warn: '#ffb627', info: '#5aa9e6' };
  const node = (x: number, y: number, w: number, h: number, title: string, sub: string, state: 'ok' | 'down' | 'off' = 'ok') => (
    <g>
      <rect x={x - w / 2} y={y - h / 2} width={w} height={h} rx="8" fill={state === 'down' ? 'rgba(255,107,139,.12)' : '#14171a'} stroke={state === 'down' ? '#ff6b8b' : state === 'off' ? '#2b3137' : '#3a424a'} stroke-dasharray={state === 'off' ? '4 3' : undefined} />
      <text x={x} y={y - 3} text-anchor="middle" fill={state === 'off' ? '#6c757d' : '#ece6da'} font-size="10.5" font-weight="700">{title}</text>
      <text x={x} y={y + 11} text-anchor="middle" fill={state === 'down' ? '#ff6b8b' : '#9aa3ab'} font-size="8.5">{sub}</text>
    </g>
  );
  return (
    <svg viewBox="0 0 380 260" width="100%" style="max-height:340px" role="img" aria-label="Схема конвейера доставки">
      {(Object.keys(EDGE_PATHS) as Edge[]).map((e) => {
        const off = (e === 'api-broker' && m.outbox) || ((e === 'db-relay' || e === 'relay-broker') && !m.outbox) || ((e === 'worker-retry' || e === 'retry-broker') && !m.retries) || (e === 'worker-dlq' && !m.dlq);
        const k = edges.get(e);
        return <path key={e} d={EDGE_PATHS[e]} fill="none" stroke={k ? color[k] : off ? '#1f2429' : '#2b3137'} stroke-width={k ? 2.4 : 1.5} stroke-dasharray={off ? '3 4' : undefined} />;
      })}
      {f && [...edges.entries()].map(([e, k]) => (
        <circle key={`${f.tick}-${e}`} r="4.5" fill={color[k]}>
          <animateMotion dur="0.35s" fill="freeze" {...({ path: EDGE_PATHS[e] } as Record<string, string>)} />
        </circle>
      ))}
      {node(42, 48, 58, 44, 'API', '201 Created')}
      {node(180, 48, 64, 44, 'Postgres', m.outbox ? `outbox: ${f?.outbox ?? 0}` : 'messages')}
      {node(318, 48, 58, 44, 'relay', m.outbox ? 'SKIP LOCKED' : 'нет', m.outbox ? 'ok' : 'off')}
      <g>
        <rect x="288" y="142" width="62" height="98" rx="8" fill={brokerDown ? 'rgba(255,107,139,.12)' : '#14171a'} stroke={brokerDown ? '#ff6b8b' : '#3a424a'} />
        <text x="319" y="158" text-anchor="middle" fill="#ece6da" font-size="10.5" font-weight="700">RabbitMQ</text>
        <text x="319" y="174" text-anchor="middle" fill={brokerDown ? '#ff6b8b' : '#9aa3ab'} font-size="8.5">{brokerDown ? 'НЕДОСТУПЕН' : `delivery.q ${f?.queue ?? 0}`}</text>
        <text x="319" y="194" text-anchor="middle" fill={m.retries ? '#9aa3ab' : '#4a535c'} font-size="8.5">retry {f?.retry ?? 0}</text>
        <text x="319" y="226" text-anchor="middle" fill={m.dlq ? '#ffb627' : '#4a535c'} font-size="8.5">dead.q {f?.dlq ?? 0}</text>
      </g>
      {node(176, 178, 60, 44, 'worker', m.ackAfterCommit ? 'ack после COMMIT' : 'auto-ack')}
      {node(42, 178, 60, 44, 'получатель', recvDown ? '500' : m.idempotentReceiver ? 'дедуп по id' : '200', recvDown ? 'down' : 'ok')}
      <text x="190" y="252" text-anchor="middle" fill="#6c757d" font-size="9">тик {f?.tick ?? 0}</text>
    </svg>
  );
}

function RequestsChart({ frames, upto, peakLimit, recoverAt }: { frames: Frame[]; upto: number; peakLimit?: number; recoverAt?: number }) {
  const shown = frames.slice(0, upto + 1);
  const maxT = Math.max(120, frames.length);
  const maxV = Math.max(12, ...frames.map((f) => f.requests));
  const W = 360, H = 90;
  return (
    <svg viewBox={`0 0 ${W} ${H + 16}`} width="100%" role="img" aria-label="Запросы к получателю по тикам">
      <rect x="0" y="0" width={W} height={H} fill="#0a0c0d" rx="6" />
      {recoverAt !== undefined && <rect x={0} y={0} width={(recoverAt / maxT) * W} height={H} fill="rgba(255,107,139,.06)" />}
      {peakLimit !== undefined && (
        <>
          <line x1="0" x2={W} y1={H - (peakLimit / maxV) * H} y2={H - (peakLimit / maxV) * H} stroke="#ffb627" stroke-dasharray="4 3" />
          <text x={W - 4} y={H - (peakLimit / maxV) * H - 3} text-anchor="end" fill="#ffb627" font-size="8">порог {peakLimit}</text>
        </>
      )}
      {shown.map((f) => f.requests > 0 && (
        <rect key={f.tick} x={(f.tick / maxT) * W} y={H - (f.requests / maxV) * H} width={Math.max(1.5, W / maxT)} height={(f.requests / maxV) * H} fill={!f.receiverUp ? '#ff6b8b' : f.requests > (peakLimit ?? 99) ? '#ffb627' : '#5aa9e6'} />
      ))}
      <text x="2" y={H + 12} fill="#6c757d" font-size="8">запросы к получателю за тик · красное: получатель лежит</text>
    </svg>
  );
}

function Factory() {
  const [levelId, setLevelId] = useState(LEVELS[0].id);
  const level = LEVELS.find((l) => l.id === levelId)!;
  const [m, setM] = useState<Mechanisms>({ ...ALL_OFF });
  const [result, setResult] = useState<Result | null>(null);
  const [cursor, setCursor] = useState(0);
  const [log, setLog] = useState<{ tick: number; text: string; kind: string }[]>([]);
  const timer = useRef<number | null>(null);
  const logRef = useRef<HTMLDivElement>(null);

  const stop = () => { if (timer.current) clearTimeout(timer.current); timer.current = null; };
  useEffect(() => stop, []);
  useEffect(() => { stop(); setResult(null); setLog([]); setCursor(0); }, [levelId, m]);
  useEffect(() => { logRef.current?.scrollTo(0, logRef.current.scrollHeight); }, [log]);

  const finish = (r: Result) => {
    const ok = passes(level, r);
    if (ok) {
      play('star');
      win('hookflow', level.id);
      if (level.id === 'chaos') unlock('zero-loss');
    } else play('bad');
  };

  const run = () => {
    stop();
    const r = simulate(m, level);
    setResult(r);
    setLog([]);
    setCursor(0);
    let i = 0;
    const tickFn = () => {
      if (i >= r.frames.length) { timer.current = null; finish(r); return; }
      const f = r.frames[i];
      setCursor(i);
      if (f.events.length) setLog((L) => [...L, ...f.events.map((e) => ({ tick: f.tick, text: e.text, kind: e.kind }))].slice(-200));
      i++;
      timer.current = window.setTimeout(tickFn, f.events.length ? 260 : 18);
    };
    tickFn();
  };
  const skip = () => {
    if (!result) return;
    stop();
    setCursor(result.frames.length - 1);
    setLog(result.frames.flatMap((f) => f.events.map((e) => ({ tick: f.tick, text: e.text, kind: e.kind }))).slice(-200));
    finish(result);
  };

  const frame = result ? result.frames[cursor] : null;
  const done = result && cursor >= result.frames.length - 1 && timer.current === null;
  const live = useMemo(() => {
    if (!result) return null;
    return { delivered: result.frames[cursor].effects, dlq: result.frames[cursor].dlq };
  }, [result, cursor]);

  return (
    <div class="stack">
      <div class="panel stack">
        <Seg label="Уровень" value={levelId} onChange={setLevelId} options={LEVELS.map((l) => ({ id: l.id, label: l.title }))} />
        <p class="small muted" style="margin:0">{level.story}</p>
      </div>
      <div class="grid side">
        <div class="stack">
          <div class="panel tight">
            <Diagram frame={frame} m={m} />
          </div>
          <div class="kpis">
            <div class="kpi"><div class="v">{level.arrivals.length}</div><div class="l">принято (201)</div></div>
            <div class="kpi good"><div class="v">{live?.delivered ?? 0}</div><div class="l">доставлено</div></div>
            <div class={`kpi ${done && result!.lost ? 'bad' : ''}`}><div class="v">{done ? result!.lost : '…'}</div><div class="l">потеряно</div></div>
            <div class={`kpi ${done && result!.duplicates ? 'bad' : ''}`}><div class="v">{done ? result!.duplicates : '…'}</div><div class="l">дублей у получателя</div></div>
          </div>
          {result && <RequestsChart frames={result.frames} upto={cursor} peakLimit={level.peakLimit} recoverAt={level.faults.receiverDown?.[1]} />}
          <div class="log" ref={logRef} aria-live="polite">
            {log.length === 0 && <div class="dim">Включи механизмы справа и запусти поток событий. Цель: 0 потерь и 0 дублей.</div>}
            {log.map((l, k) => <div key={k} class={l.kind === 'bad' ? 'error' : l.kind === 'warn' ? 'block' : l.kind === 'ok' ? 'info' : 'result'}>[{String(l.tick).padStart(3, ' ')}] {l.text}</div>)}
          </div>
        </div>
        <div class="stack">
          <div class="panel stack">
            <b>Механизмы</b>
            {MECHANISMS.map((x) => (
              <label key={x.id} class="toggle">
                <input type="checkbox" checked={m[x.id]} onChange={(e) => { const v = (e.target as HTMLInputElement).checked; setM({ ...m, [x.id]: v }); }} />
                <span><b>{x.title}</b><br /><span class="small muted">{x.text}</span></span>
              </label>
            ))}
            <div class="stack" style="gap:6px">
              <span class="small"><b>Jitter ретраев</b></span>
              <Seg<JitterMode> label="Jitter" value={m.jitter} onChange={(v) => setM({ ...m, jitter: v })} options={JITTER_MODES.map((j) => ({ id: j.id, label: j.title }))} />
            </div>
          </div>
          <div class="sim-controls">
            <button class="primary" onClick={run}>▶ Запустить поток</button>
            <button onClick={skip} disabled={!result}>⏭ К итогу</button>
          </div>
          {done && result && (
            <div class={`callout ${passes(level, result) ? 'good' : 'bad'} pop`}>
              {passes(level, result) ? (
                <p><b>Уровень пройден.</b> Потерь 0, дублей 0{level.peakLimit !== undefined ? `, пик после восстановления ${result.peakAfterRecovery} ≤ ${level.peakLimit}` : ''}. В dead.q: {result.inDlq}.</p>
              ) : (
                <>
                  <p><b>Не пройдено.</b></p>
                  <ul class="small" style="margin:0;padding-left:18px">
                    {result.lost > 0 && <li>Потеряны: {result.lostIds.map((i) => `#${i}`).join(', ')}. Ищи в журнале красные строки.</li>}
                    {result.duplicates > 0 && <li>Получатель обработал дважды: {result.dupIds.map((i) => `#${i}`).join(', ')}.</li>}
                    {level.peakLimit !== undefined && result.peakAfterRecovery > level.peakLimit && <li>Пик после восстановления {result.peakAfterRecovery} запросов за тик (порог {level.peakLimit}): ретраи пришли волной.</li>}
                  </ul>
                </>
              )}
              {m.retries && m.jitter === 'expiration' && result.maxLatenessTicks > 0 && <p class="small" style="margin-top:6px">Head-of-line: самый поздний ретрай опоздал на {result.maxLatenessTicks} тиков относительно своего срока.</p>}
            </div>
          )}
        </div>
      </div>
      <HolInsight />
      <RealData>
        <p class="small">Бенчмарк HookFlow в CI (4 vCPU, всё на одной машине): до 250 сообщений/с без накопления очереди, на 500 и 1000 сервис насыщается (принято около 341 и 332 в секунду). Цель из ТЗ, 1000/с, не достигнута, причина не профилирована. Всё принятое доставлено, дублей ноль.</p>
        <p class="small" style="margin:0">Тест «50 параллельных relay» подтверждает, что без сбоев каждая строка outbox опубликована ровно один раз.</p>
      </RealData>
    </div>
  );
}

function HolInsight() {
  return (
    <Theory title="Находка модели: jitter через expiration и всплеск">
      <p>RabbitMQ проверяет TTL только у сообщения в голове очереди (это и есть head-of-line из ADR 0004). Если тридцать доставок упали в один момент и легли в одну retry-очередь со случайными expiration, они выходят не по своим срокам, а «рекордами»: каждое ждёт, пока истечёт самое долгое перед ним. Всплеск снова собирается в несколько волн. Число волн у случайной последовательности растёт примерно как ln n, поэтому тысяча одновременных отказов вернётся всего несколькими пачками.</p>
      <p>Вариант 2 из ADR 0004, несколько очередей с фиксированными TTL на уровень (здесь 0.8, 0.85, 0.9, 0.95 и 1.0 базовой задержки), не страдает от этого: внутри каждой очереди срок у всех одинаковый, порядок FIFO совпадает с порядком истечения. Цена: больше очередей и дискретный разброс.</p>
      <p class="small muted">Это вывод из модели, а не замер на реальном брокере. Его стоит проверить интеграционным тестом в HookFlow: 1000 одновременных отказов, гистограмма времени возврата из delivery.retry.5s. Отличная тема, чтобы показать на собеседовании, что ты понимаешь цену своего решения.</p>
      <p class="row"><GhLink repo="hookflow" path="docs/adr/0004-retry-jitter-and-delivery-guarantees.md" /> <GhLink repo="hookflow" path="packages/core/src/schedule.ts" /></p>
    </Theory>
  );
}

function DeliveryTheory() {
  const [picked, setPicked] = useState<Record<number, number>>({});
  const QUIZ = [
    { q: 'Воркер получил 200 от получателя и сразу упал. Что увидит получатель при at-least-once?', a: ['Ничего, сообщение потеряно', 'Тот же запрос ещё раз, с тем же webhook-id', 'Запрос с новым id'], c: 1 },
    { q: 'Какой механизм закрывает окно «COMMIT прошёл, publish не успел»?', a: ['Publisher confirms', 'Transactional outbox', 'Идемпотентный получатель'], c: 1 },
    { q: 'Relay получил confirm и упал до COMMIT. Что будет?', a: ['Сообщение потеряно', 'Строка опубликуется повторно: дубль в очереди', 'Брокер отменит сообщение'], c: 1 },
  ];
  return (
    <div class="stack">
      <div class="panel">
        <h3>At-most-once, at-least-once, exactly-once</h3>
        <p><b>At-most-once</b>: отправили и забыли. Подтверждаем до обработки (auto-ack), не повторяем. Дублей нет, потери возможны.</p>
        <p><b>At-least-once</b>: подтверждаем после обработки и повторяем при сомнении. Потерь нет, дубли возможны. HookFlow и Discord-мост работают так.</p>
        <p><b>Exactly-once</b> как свойство сети недостижимо: отправитель не может отличить «запрос не дошёл» от «дошёл, но ответ или запись результата потерялись» (задача двух генералов). Достижим <b>эффект ровно один раз</b>: at-least-once плюс идемпотентный получатель. Внутри одной системы этого иногда добиваются транзакцией, которая атомарно пишет результат и отметку «обработано», но внешний HTTP в такую транзакцию не входит.</p>
      </div>
      <div class="panel">
        <h3>Какое окно закрывает какой механизм</h3>
        <div class="scroll-x">
          <table class="data">
            <thead><tr><th>Отказ</th><th>Без защиты</th><th>Механизм</th></tr></thead>
            <tbody>
              <tr><td>Брокер лежит при приёме</td><td>201 отдан, событие не ушло</td><td>Outbox: API пишет только в Postgres</td></tr>
              <tr><td>Процесс умер между COMMIT и publish</td><td>потеря</td><td>Outbox</td></tr>
              <tr><td>Publish ушёл в буфер, брокер упал</td><td>published_at врёт</td><td>Publisher confirms</td></tr>
              <tr><td>Relay упал после confirm до COMMIT</td><td>повторная публикация</td><td>Проверка статуса в воркере, идемпотентность</td></tr>
              <tr><td>Воркер упал до отправки</td><td>потеря при auto-ack</td><td>Ack после COMMIT</td></tr>
              <tr><td>Воркер упал после 200 до записи</td><td>дубль у получателя</td><td>Только идемпотентный получатель (webhook-id)</td></tr>
              <tr><td>Получатель 500</td><td>потеря без ретраев</td><td>TTL-очереди + DLX, 7 попыток, потом dead.q</td></tr>
              <tr><td>Тысяча ретраев одновременно</td><td>thundering herd</td><td>Jitter (и его цена: head-of-line)</td></tr>
            </tbody>
          </table>
        </div>
        <p class="small muted" style="margin:8px 0 0">Сжатые уровни ретраев в модели: {TIERS.map((t, i) => `${TIER_LABELS[i]}→${t}`).join(', ')} тиков.</p>
      </div>
      <div class="panel stack">
        <h3>Проверь себя</h3>
        {QUIZ.map((x, i) => (
          <div key={i} class="stack" style="gap:6px">
            <b class="small">{x.q}</b>
            <div class="choice-list">
              {x.a.map((o, k) => (
                <button key={k} class={`choice ${picked[i] !== undefined && k === x.c ? 'correct' : ''} ${picked[i] === k && k !== x.c ? 'wrong' : ''}`} disabled={picked[i] !== undefined}
                  onClick={() => { setPicked({ ...picked, [i]: k }); if (k === x.c) { play('good'); awardXp(5); } else play('bad'); }}>{o}</button>
              ))}
            </div>
          </div>
        ))}
      </div>
      <p class="row"><GhLink repo="hookflow" path="docs/adr/0003-transactional-outbox-per-delivery.md" /> <GhLink repo="hookflow" path="packages/core/src/relay.ts" /> <GhLink repo="hookflow" path="apps/worker/src/consumer.ts" /> <GhLink repo="hookflow" path="docs/interview-notes.md" /></p>
    </div>
  );
}
