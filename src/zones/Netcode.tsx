import { useEffect, useRef, useState } from 'preact/hooks';
import { ackedSeqs, autopilot, DEFAULT_NET, H, MUD, NetSim, runHeadless, seqGreater, smoothEnough, W, type NetParams, type NetReport } from '../engines/netcode';
import { BossQuiz, ChallengeList, GhLink, RealData, Tabs, Theory, ZoneHeader, win } from '../ui/common';
import { awardXp, unlock } from '../core/game';
import { play } from '../core/sound';

export function NetcodeZone() {
  const [tab, setTab] = useState<'lab' | 'seq' | 'goals' | 'boss'>('lab');
  return (
    <div>
      <ZoneHeader zone="netcode" />
      <Tabs tabs={[{ id: 'lab', label: 'Лаборатория' }, { id: 'seq', label: 'seq / ack' }, { id: 'goals', label: 'Испытания' }, { id: 'boss', label: 'Босс' }]} value={tab} onChange={setTab} />
      {tab === 'lab' && <Lab />}
      {tab === 'seq' && <SeqPuzzle />}
      {tab === 'goals' && <ChallengeList zone="netcode" />}
      {tab === 'boss' && <BossQuiz zone="netcode" />}
    </div>
  );
}

const TOGGLES: { id: 'prediction' | 'reconciliation' | 'interpolation' | 'redundancy' | 'serverOnlyRule'; title: string; text: string }[] = [
  { id: 'prediction', title: 'Client-side prediction', text: 'Клиент применяет свой ввод сразу, не дожидаясь сервера.' },
  { id: 'reconciliation', title: 'Reconciliation', text: 'Снапшот: выбросить подтверждённые вводы, встать в серверное состояние, переиграть остальные. Без неё клиент просто прыгает в старую позицию сервера.' },
  { id: 'interpolation', title: 'Интерполяция 100 мс', text: 'Чужие рисуются на 3 тика в прошлом между двумя снапшотами.' },
  { id: 'redundancy', title: 'Избыточные вводы', text: 'В каждом пакете все неподтверждённые вводы (до 8): потеря пакета ничего не стоит.' },
  { id: 'serverOnlyRule', title: 'Сервер знает больше', text: 'Грязь в центре замедляет игрока, но клиент о ней не знает: поправки неизбежны.' },
];

function Lab() {
  const [p, setP] = useState<NetParams>({ ...DEFAULT_NET });
  const [auto, setAuto] = useState(true);
  const [report, setReport] = useState<NetReport | null>(null);
  const [live, setLive] = useState({ corr: 0, delay: 0, lost: 0 });
  const canvas = useRef<HTMLCanvasElement>(null);
  const simRef = useRef<NetSim>(new NetSim(p));
  const keys = useRef({ dx: 0, dy: 0 });
  const autoRef = useRef(auto);
  autoRef.current = auto;

  useEffect(() => { simRef.current = new NetSim(p); setReport(null); }, [p]);

  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    let acc = 0;
    let frameN = 0;
    let uiTick = 0;
    const loop = (now: number) => {
      acc += Math.min(100, now - last);
      last = now;
      const sim = simRef.current;
      while (acc >= 1000 / 60) {
        acc -= 1000 / 60;
        sim.frame(autoRef.current ? autopilot(frameN) : keys.current);
        frameN++;
      }
      draw(canvas.current, sim);
      if (++uiTick % 15 === 0) setLive({ corr: sim.lastCorrection, delay: sim.inputDelayMs(), lost: sim.stats.packetsLost });
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);

  useEffect(() => {
    const map: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1], a: [-1, 0], d: [1, 0], w: [0, -1], s: [0, 1] };
    const down = new Set<string>();
    const update = () => {
      let dx = 0, dy = 0;
      down.forEach((k) => { dx += map[k][0]; dy += map[k][1]; });
      keys.current = { dx: Math.sign(dx), dy: Math.sign(dy) };
    };
    const kd = (e: KeyboardEvent) => { if (map[e.key] && document.activeElement === canvas.current) { e.preventDefault(); down.add(e.key); setAuto(false); update(); } };
    const ku = (e: KeyboardEvent) => { if (map[e.key]) { down.delete(e.key); update(); } };
    window.addEventListener('keydown', kd);
    window.addEventListener('keyup', ku);
    return () => { window.removeEventListener('keydown', kd); window.removeEventListener('keyup', ku); };
  }, []);

  const test = () => {
    const r = runHeadless(p);
    setReport(r);
    const rtt = p.latencyMs * 2;
    if (rtt >= 150 && r.inputDelayMs < 20) win('netcode', 'feel');
    if (rtt >= 150 && p.loss >= 0.1 && !p.serverOnlyRule && smoothEnough(r)) { win('netcode', 'smooth'); unlock('smooth'); }
    play(smoothEnough(r) ? 'good' : 'bad');
  };

  const pad = (dx: number, dy: number) => ({
    onPointerDown: (e: PointerEvent) => { e.preventDefault(); setAuto(false); keys.current = { dx, dy }; },
    onPointerUp: () => { keys.current = { dx: 0, dy: 0 }; },
    onPointerLeave: () => { keys.current = { dx: 0, dy: 0 }; },
  });

  return (
    <div class="stack">
      <div class="grid side">
        <div class="stack">
          <canvas ref={canvas} tabIndex={0} aria-label="Симуляция: слева клиент, справа сервер. Стрелки или WASD управляют игроком" style="width:100%;height:200px;border-radius:10px;background:#0a0c0d;outline-offset:2px" />
          <div class="row between">
            <label class="toggle small" style="padding:6px 10px"><input type="checkbox" checked={auto} onChange={(e) => setAuto((e.target as HTMLInputElement).checked)} /><span>автопилот</span></label>
            <div class="row" style="gap:4px" aria-label="Управление">
              <button class="small" {...pad(-1, 0)} aria-label="влево">◀</button>
              <button class="small" {...pad(0, -1)} aria-label="вверх">▲</button>
              <button class="small" {...pad(0, 1)} aria-label="вниз">▼</button>
              <button class="small" {...pad(1, 0)} aria-label="вправо">▶</button>
            </div>
          </div>
          <div class="kpis">
            <div class={`kpi ${live.delay > 50 ? 'bad' : 'good'}`}><div class="v">{live.delay}</div><div class="l">задержка ввода, мс</div></div>
            <div class={`kpi ${live.corr > 1 ? 'warn' : ''}`}><div class="v">{live.corr.toFixed(1)}</div><div class="l">последняя поправка</div></div>
            <div class="kpi"><div class="v">{p.latencyMs * 2}</div><div class="l">RTT, мс</div></div>
            <div class="kpi"><div class="v">{live.lost}</div><div class="l">потеряно пакетов</div></div>
          </div>
          <p class="tiny dim" style="margin:0">Слева то, что видит игрок; полупрозрачный круг это последняя позиция от сервера. Справа истина на сервере. Синий: ты, жёлтый: чужой игрок (бот). Кликни по полю и управляй стрелками или WASD.</p>
        </div>
        <div class="stack">
          <div class="panel stack">
            <label class="small">RTT: <b>{p.latencyMs * 2} мс</b><input type="range" min="0" max="300" step="10" value={p.latencyMs * 2} onInput={(e) => setP({ ...p, latencyMs: +(e.target as HTMLInputElement).value / 2 })} /></label>
            <label class="small">Потери: <b>{Math.round(p.loss * 100)}%</b><input type="range" min="0" max="30" value={Math.round(p.loss * 100)} onInput={(e) => setP({ ...p, loss: +(e.target as HTMLInputElement).value / 100 })} /></label>
            {TOGGLES.map((t) => (
              <label key={t.id} class="toggle">
                <input type="checkbox" checked={p[t.id]} onChange={(e) => setP({ ...p, [t.id]: (e.target as HTMLInputElement).checked })} />
                <span><b>{t.title}</b><br /><span class="small muted">{t.text}</span></span>
              </label>
            ))}
            <button class="primary" onClick={test}>Испытание: 8 секунд автопилота</button>
          </div>
          {report && (
            <div class={`callout ${smoothEnough(report) ? 'good' : 'bad'} pop small`}>
              <p class="mono" style="margin-bottom:6px">задержка ввода {report.inputDelayMs} мс · поправка средняя {report.meanCorrection.toFixed(2)}, макс {report.maxCorrection.toFixed(1)} · рывки чужого {Math.round(report.stutter * 100)}% кадров · ошибка после остановки {report.finalError.toFixed(2)}</p>
              <p style="margin:0">{smoothEnough(report) ? 'Плавно: ввод мгновенный, поправок почти нет, чужие без рывков.' : [report.inputDelayMs >= 20 && 'ввод ждёт сервер', report.meanCorrection >= 1 && 'заметные поправки', report.stutter >= 0.1 && 'чужие дёргаются', report.finalError >= 2 && 'клиент разошёлся с сервером'].filter(Boolean).join(', ') + '.'}</p>
            </div>
          )}
        </div>
      </div>
      <Theory title="Что моделируется (и как это в SwarmArena)">
        <p>Сервер на 30 Гц применяет каждый ввод ровно один раз в порядке seq, клиент вызывает ту же функцию движения над теми же вводами (ADR 0002), поэтому без «тайных» правил предсказание совпадает с сервером и поправок нет. Снапшот несёт <code>last_input_seq</code>; reconciliation выбрасывает подтверждённые вводы, встаёт в серверное состояние и переигрывает оставшиеся. Ввод шлётся каждый тик вместе со всеми неподтверждёнными (до 8), сервер отбрасывает seq ≤ highest_seq. Чужие игроки рисуются на 3 тика в прошлом; часы интерполяции идут по реальному времени и мягко подтягиваются к «новейший тик − 3».</p>
        <p style="margin:0">Не моделируются: дельта-снапшоты, надёжный канал, lag compensation, interest management. <GhLink repo="swarm-arena-netcode" path="src/client/predictor.hpp" /> <GhLink repo="swarm-arena-netcode" path="docs/protocol.md" /> <a href="https://chevvyokk.github.io/swarm-arena-netcode/" target="_blank" rel="noopener noreferrer">Живое WASM-демо ↗</a></p>
      </Theory>
      <RealData>
        <p class="small" style="margin:0">Интеграционные тесты SwarmArena: настоящий сервер и 8 ботов по UDP на loopback, 40 мс задержки в каждую сторону, 10 мс джиттера, потери 0, 5 и 20%. При 20% потерь средняя поправка около 0.02 единицы, максимальная 0.63 (мир 3000 единиц, скорость 6 за шаг). Тик сервера на 500 ботах: p99 3.6 мс из бюджета 33.3 мс, но без потерь: нагрузка и потери вместе не тестировались.</p>
      </RealData>
    </div>
  );
}

function draw(c: HTMLCanvasElement | null, sim: NetSim) {
  if (!c) return;
  const dpr = window.devicePixelRatio || 1;
  const cw = c.clientWidth;
  const vertical = cw < 560;
  const pw = vertical ? cw : cw / 2; // panel width
  const ph = (pw - 12) * (H / W) + 26; // panel height keeps the world's aspect ratio
  const ch = vertical ? ph * 2 : ph;
  if (c.style.height !== `${ch}px`) c.style.height = `${ch}px`;
  if (c.width !== Math.round(cw * dpr) || c.height !== Math.round(ch * dpr)) { c.width = Math.round(cw * dpr); c.height = Math.round(ch * dpr); }
  const g = c.getContext('2d')!;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = '#0a0c0d';
  g.fillRect(0, 0, cw, ch);
  const panel = (ox: number, oy: number, title: string, own: { x: number; y: number }, bot: { x: number; y: number }, ghost: { x: number; y: number } | null) => {
    const sx = (pw - 12) / W, sy = sx;
    const X = (x: number) => ox + 6 + x * sx, Y = (y: number) => oy + 20 + y * sy;
    g.strokeStyle = '#2b3137'; g.strokeRect(ox + 6, oy + 20, W * sx, H * sy);
    if (sim.p.serverOnlyRule && title.startsWith('СЕРВЕР')) { g.fillStyle = 'rgba(176,122,79,.18)'; g.fillRect(X(MUD.x), Y(MUD.y), MUD.w * sx, MUD.h * sy); }
    g.fillStyle = '#9aa3ab'; g.font = '10px monospace'; g.fillText(title, ox + 8, oy + 13);
    if (ghost) { g.fillStyle = 'rgba(90,169,230,.25)'; g.beginPath(); g.arc(X(ghost.x), Y(ghost.y), 8, 0, Math.PI * 2); g.fill(); }
    g.fillStyle = '#5aa9e6'; g.beginPath(); g.arc(X(own.x), Y(own.y), 7, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#ffb627'; g.beginPath(); g.arc(X(bot.x), Y(bot.y), 7, 0, Math.PI * 2); g.fill();
  };
  const latest = sim.snaps[sim.snaps.length - 1];
  panel(0, 0, 'КЛИЕНТ ВИДИТ', sim.renderOwn, sim.renderBot, latest ? latest.player : null);
  const tick = sim.serverTick;
  panel(vertical ? 0 : pw, vertical ? ph : 0, `СЕРВЕР · тик ${tick}`, sim.serverPlayer, { x: 450 + Math.cos(tick * 0.06) * 90, y: 150 + Math.sin(tick * 0.06) * 90 }, null);
}

interface SeqQ { kind: 'cmp'; a: number; b: number }
interface AckQ { kind: 'ack'; ack: number; bits: number; probe: number }

function makeQuestions(): (SeqQ | AckQ)[] {
  return [
    { kind: 'cmp', a: 65530, b: 4 },
    { kind: 'cmp', a: 1200, b: 1100 },
    { kind: 'cmp', a: 10, b: 40000 },
    { kind: 'cmp', a: 32000, b: 100 },
    { kind: 'ack', ack: 2, bits: 0b10101, probe: 65534 },
    { kind: 'ack', ack: 500, bits: 0b1101, probe: 498 },
  ];
}

function SeqPuzzle() {
  const qs = useRef(makeQuestions()).current;
  const [answers, setAnswers] = useState<Record<number, boolean>>({});
  const correct = (q: SeqQ | AckQ) => (q.kind === 'cmp' ? seqGreater(q.a, q.b) : ackedSeqs(q.ack, q.bits).includes(q.probe));
  const answer = (i: number, v: boolean) => {
    if (answers[i] !== undefined) return;
    const next = { ...answers, [i]: v };
    setAnswers(next);
    const ok = v === correct(qs[i]);
    play(ok ? 'good' : 'bad');
    if (ok) awardXp(5);
    if (Object.keys(next).length === qs.length && qs.every((q, k) => next[k] === correct(q))) { win('netcode', 'seq'); unlock('wraparound'); }
  };
  return (
    <div class="grid side">
      <div class="stack">
        {qs.map((q, i) => {
          const done = answers[i] !== undefined;
          const ok = done && answers[i] === correct(q);
          return (
            <div key={i} class="panel tight stack" style="gap:6px">
              {q.kind === 'cmp'
                ? <b class="small">Пакет <code>{q.a}</code> новее пакета <code>{q.b}</code>? (u16)</b>
                : <b class="small">ack = <code>{q.ack}</code>, ack_bits = <code>{q.bits.toString(2).padStart(8, '0')}</code>. Пакет <code>{q.probe}</code> получен?</b>}
              <div class="row">
                <button class={`small ${done && correct(q) ? 'good' : ''}`} disabled={done} onClick={() => answer(i, true)}>Да</button>
                <button class={`small ${done && !correct(q) ? 'good' : ''}`} disabled={done} onClick={() => answer(i, false)}>Нет</button>
                {done && <span class={`tag ${ok ? 'good' : 'bad'}`}>{ok ? 'верно' : 'мимо'}</span>}
              </div>
              {done && (
                <span class="tiny muted">{q.kind === 'cmp'
                  ? `Разница ${Math.abs(q.a - q.b)} ${Math.abs(q.a - q.b) > 32768 ? '> 32768: был переход через ноль, побеждает меньшее число' : '≤ 32768: обычное сравнение'}.`
                  : `Бит n означает пакет ack − n по модулю 65536. Подтверждены: ${ackedSeqs(q.ack, q.bits).join(', ')}.`}</span>
              )}
            </div>
          );
        })}
      </div>
      <Theory title="seq, ack, ack_bits" open>
        <p>Каждый Data-пакет SwarmArena несёт свой <code>seq</code> (u16), <code>ack</code>, последний полученный seq собеседника, и <code>ack_bits</code> (u32), где бит n значит «пакет ack − n получен». Так одним заголовком подтверждаются 32 последних пакета, даже если часть ответов потерялась.</p>
        <p>После 65535 идёт 0, поэтому «больше» считается через половину диапазона: a новее b, если (a &gt; b и a − b ≤ 32768) или (a &lt; b и b − a &gt; 32768).</p>
        <p style="margin:0">Эта схема (по статьям Glenn Fiedler) даёт RTT (srtt = 7/8·srtt + 1/8·sample), отсев дублей и счётчик потерь, но ничего не переотправляет: снапшоты устаревают, вводы избыточны, а для join/leave/смерти есть отдельный надёжный канал с <code>rel_ack</code> (go-back-N).</p>
      </Theory>
    </div>
  );
}
