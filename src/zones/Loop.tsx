import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { BLOCKS, PUZZLES, printProgram, runLoop, type LoopFrame, type Stmt } from '../engines/eventloop';
import { DEFAULT_PARAMS, hashMs, simulateLoop, type HashMode, type LoopSimParams, type LoopSimResult } from '../engines/loopsim';
import { BossQuiz, ChallengeList, GhLink, RealData, Seg, Tabs, Theory, ZoneHeader, win } from '../ui/common';
import { awardXp, bump, unlock } from '../core/game';
import { play } from '../core/sound';

export function LoopZone() {
  const [tab, setTab] = useState<'predict' | 'build' | 'bcrypt' | 'goals' | 'boss'>('predict');
  return (
    <div>
      <ZoneHeader zone="loop" />
      <Tabs tabs={[{ id: 'predict', label: 'Предскажи порядок' }, { id: 'build', label: 'Конструктор' }, { id: 'bcrypt', label: 'Симулятор bcrypt' }, { id: 'goals', label: 'Испытания' }, { id: 'boss', label: 'Босс' }]} value={tab} onChange={setTab} />
      {tab === 'predict' && <Predict />}
      {tab === 'build' && <Builder />}
      {tab === 'bcrypt' && <BcryptLab />}
      {tab === 'goals' && <ChallengeList zone="loop" />}
      {tab === 'boss' && <BossQuiz zone="loop" />}
    </div>
  );
}

function Queue({ title, items, color }: { title: string; items: string[]; color: string }) {
  return (
    <div class="panel tight" style="min-height:96px">
      <div class="tiny mono" style={`color:${color};margin-bottom:6px`}>{title}</div>
      <div class="stack" style="gap:4px">
        {items.length === 0 && <span class="tiny dim">пусто</span>}
        {items.map((x, i) => <span key={i} class="tag pop" style={`border-color:${color};color:${color};white-space:normal`}>{x}</span>)}
      </div>
    </div>
  );
}

export function LoopViz({ frames, autoStart }: { frames: LoopFrame[]; autoStart?: boolean }) {
  const [i, setI] = useState(0);
  const [auto, setAuto] = useState(!!autoStart);
  useEffect(() => { setI(0); setAuto(!!autoStart); }, [frames]);
  useEffect(() => {
    if (!auto) return;
    if (i >= frames.length - 1) { setAuto(false); return; }
    const t = setTimeout(() => setI(i + 1), 700);
    return () => clearTimeout(t);
  }, [auto, i, frames]);
  const f = frames[Math.min(i, frames.length - 1)];
  if (!f) return null;
  return (
    <div class="stack">
      <div class="callout small" aria-live="polite"><b>Шаг {i + 1}/{frames.length}.</b> {f.note}</div>
      <div class="grid" style="grid-template-columns:repeat(2,1fr)">
        <Queue title="СТЕК ВЫЗОВОВ" items={[...f.stack].reverse()} color="#ece6da" />
        <Queue title="process.nextTick" items={f.ticks} color="#ff6b8b" />
        <Queue title="МИКРОЗАДАЧИ (promise)" items={f.micro} color="#39d0a3" />
        <Queue title="ТАЙМЕРЫ" items={f.timers} color="#ffb627" />
      </div>
      <div class="panel tight">
        <div class="tiny mono dim" style="margin-bottom:4px">ВЫВОД</div>
        <div class="row mono">{f.output.length ? f.output.map((o, k) => <span key={k} class="tag info pop">{o}</span>) : <span class="dim tiny">ничего</span>}</div>
      </div>
      <div class="sim-controls">
        <button onClick={() => setI(Math.max(0, i - 1))} disabled={i === 0}>← Назад</button>
        <button class="primary" onClick={() => setAuto(!auto)}>{auto ? '❚❚ Пауза' : '▶ Авто'}</button>
        <button onClick={() => setI(Math.min(frames.length - 1, i + 1))} disabled={i >= frames.length - 1}>Шаг →</button>
        <button onClick={() => setI(frames.length - 1)}>⏭</button>
      </div>
    </div>
  );
}

function shuffleTokens(xs: string[], seed: number) {
  const a = xs.map((x, i) => ({ x, k: Math.sin(seed * 999 + i * 7.13) }));
  return a.sort((p, q) => p.k - q.k).map((p) => p.x);
}

function Predict() {
  const [pi, setPi] = useState(0);
  const [answer, setAnswer] = useState<number[]>([]);
  const [checked, setChecked] = useState<boolean | null>(null);
  const [streakN, setStreakN] = useState(0);
  const pz = PUZZLES[pi];
  const run = useMemo(() => runLoop(pz.program), [pi]);
  const tokens = useMemo(() => shuffleTokens(run.output, pi + 1), [pi]);
  useEffect(() => { setAnswer([]); setChecked(null); }, [pi]);

  const check = () => {
    const ok = answer.map((k) => tokens[k]).join(' ') === run.output.join(' ');
    setChecked(ok);
    if (ok) {
      play('good');
      awardXp(10 + pi * 2, 'Верный порядок');
      bump('loop-correct');
      const s = streakN + 1;
      setStreakN(s);
      if (s >= 3) win('loop', 'predict3');
    } else {
      play('bad');
      setStreakN(0);
    }
  };

  return (
    <div class="grid side">
      <div class="stack">
        <div class="row">
          {PUZZLES.map((p, k) => <button key={p.id} class="small" aria-pressed={k === pi} style={k === pi ? 'border-color:var(--paper)' : ''} onClick={() => setPi(k)}>{k + 1}</button>)}
          <span class="tag warn">серия: {streakN}</span>
        </div>
        <div class="panel">
          <div class="row between"><b>{pz.title}</b><span class="tag">CommonJS, Node ≥ 11</span></div>
          <pre class="log" style="max-height:none;font-size:.8rem;margin:8px 0 0">{printProgram(pz.program)}</pre>
        </div>
        <div class="panel stack">
          <b class="small">Нажимай метки в том порядке, в котором они напечатаются</b>
          <div class="row">
            {tokens.map((t, k) => (
              <button key={k} class="small mono" disabled={answer.includes(k) || checked !== null} onClick={() => { setAnswer([...answer, k]); play('click'); }}>{t}</button>
            ))}
          </div>
          <div class="row mono" style="min-height:34px">
            {answer.map((k, n) => <span key={n} class={`tag ${checked === null ? 'info' : checked ? 'good' : 'bad'}`}>{tokens[k]}</span>)}
            {answer.length === 0 && <span class="dim tiny">твой ответ появится здесь</span>}
          </div>
          <div class="row">
            <button class="primary" disabled={answer.length !== tokens.length || checked !== null} onClick={check}>Проверить</button>
            <button onClick={() => { setAnswer(answer.slice(0, -1)); }} disabled={!answer.length || checked !== null}>⌫</button>
            <button onClick={() => { setAnswer([]); setChecked(null); }}>Сброс</button>
            {checked !== null && pi < PUZZLES.length - 1 && <button onClick={() => setPi(pi + 1)}>Следующая →</button>}
          </div>
          {checked !== null && (
            <div class={`callout ${checked ? 'good' : 'bad'} pop small`}>
              {checked ? 'Верно.' : <>Правильно: <b class="mono">{run.output.join(' ')}</b>.</>} {pz.hint}
            </div>
          )}
        </div>
      </div>
      <div>{checked !== null ? <LoopViz frames={run.frames} autoStart /> : (
        <div class="panel small muted">
          <p>Сначала предскажи, потом смотри, как стек вызовов и очереди разбирают программу по шагам.</p>
          <p style="margin:0">Порядок разбора в Node.js: синхронный код → вся очередь <code>process.nextTick</code> → все микрозадачи (промисы, <code>queueMicrotask</code>) → фаза timers, и после каждого колбэка таймера снова nextTick и микрозадачи.</p>
        </div>
      )}</div>
    </div>
  );
}

function Builder() {
  const [prog, setProg] = useState<{ id: string; label: string; stmt: Stmt }[]>([]);
  const [frames, setFrames] = useState<LoopFrame[] | null>(null);
  const nextLabel = () => String.fromCharCode(65 + prog.length);
  const program = prog.map((p) => p.stmt);
  return (
    <div class="grid side">
      <div class="stack">
        <div class="panel stack">
          <b class="small">Собери свою программу (до 8 блоков)</b>
          <div class="row">
            {BLOCKS.map((b) => (
              <button key={b.id} class="small" disabled={prog.length >= 8} onClick={() => { const l = nextLabel(); setProg([...prog, { id: b.id, label: l, stmt: b.make(l) }]); setFrames(null); play('click'); }}>+ {b.title}</button>
            ))}
          </div>
          <pre class="log" style="max-height:none;font-size:.8rem;margin:0">{prog.length ? printProgram(program) : '// пусто: добавь блоки'}</pre>
          <div class="row">
            <button class="primary" disabled={!prog.length} onClick={() => setFrames(runLoop(program).frames)}>▶ Выполнить</button>
            <button onClick={() => { setProg(prog.slice(0, -1)); setFrames(null); }} disabled={!prog.length}>Убрать последний</button>
            <button onClick={() => { setProg([]); setFrames(null); }}>Очистить</button>
          </div>
        </div>
        <Theory title="Почему await не делает код параллельным">
          <p>JavaScript в Node.js выполняется в одном потоке. <code>await</code> разрезает функцию на части: всё после него становится микрозадачей. Пока ждём I/O, поток свободен для других событий. Но если сама работа это CPU (хеширование, JSON на мегабайты, сортировка), то она занимает тот же поток, и никакой <code>await</code> это не изменит. Параллельность дают только другие потоки или процессы: <code>worker_threads</code>, пул libuv у нативных модулей, отдельный сервис.</p>
          <p style="margin:0">Именно это правило из ragemp-rp-server: после любого <code>await</code> состояние мира могло измениться (игрок вышел), а внутри синхронного куска кода его никто не прервёт, поэтому проверка и запись сессии стоят в одной синхронной функции.</p>
        </Theory>
      </div>
      <div>{frames ? <LoopViz frames={frames} autoStart /> : <div class="panel small muted">Нажми «Выполнить», чтобы увидеть стек и очереди.</div>}</div>
    </div>
  );
}

function Scatter({ result, progress }: { result: LoopSimResult; progress: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const dpr = window.devicePixelRatio || 1;
    const W = c.clientWidth, H = 200;
    c.width = W * dpr; c.height = H * dpr;
    const g = c.getContext('2d')!;
    g.scale(dpr, dpr);
    g.fillStyle = '#0a0c0d'; g.fillRect(0, 0, W, H);
    const pad = 30;
    const maxT = 25000;
    const y = (ms: number) => H - 18 - (Math.log10(Math.max(1, ms)) / Math.log10(5000)) * (H - 28);
    g.strokeStyle = '#2b3137'; g.fillStyle = '#6c757d'; g.font = '9px monospace';
    for (const v of [1, 10, 100, 1000]) { g.beginPath(); g.moveTo(pad, y(v)); g.lineTo(W, y(v)); g.stroke(); g.fillText(`${v}`, 2, y(v) + 3); }
    g.fillText('мс', 2, 10);
    g.fillStyle = 'rgba(255,90,54,.07)'; g.fillRect(pad, 0, ((5000 / maxT) * (W - pad)), H - 18);
    g.fillStyle = '#6c757d'; g.fillText('ramp-up: все входят', pad + 4, H - 6);
    const limit = progress * maxT;
    for (const s of result.samples) {
      if (s.t > limit) break;
      g.fillStyle = s.kind === 'login' ? 'rgba(255,182,39,.85)' : s.latency > 20 ? 'rgba(255,107,139,.75)' : 'rgba(90,169,230,.55)';
      const px = pad + (s.t / maxT) * (W - pad);
      g.fillRect(px, y(s.latency), s.kind === 'login' ? 3 : 2, s.kind === 'login' ? 3 : 2);
    }
    const p95y = y(result.game.p95);
    g.strokeStyle = '#ff5a36'; g.setLineDash([4, 3]); g.beginPath(); g.moveTo(pad, p95y); g.lineTo(W, p95y); g.stroke(); g.setLineDash([]);
    g.fillStyle = '#ff5a36'; g.fillText(`p95 ${result.game.p95.toFixed(1)} мс`, W - 90, p95y - 4);
  }, [result, progress]);
  return <canvas ref={ref} style="width:100%;height:200px;border-radius:8px" role="img" aria-label={`Задержки игровых операций: p95 ${result.game.p95.toFixed(1)} мс`} />;
}

function BcryptLab() {
  const [p, setP] = useState<LoopSimParams>({ ...DEFAULT_PARAMS });
  const [result, setResult] = useState<LoopSimResult | null>(null);
  const [progress, setProgress] = useState(1);
  const [history, setHistory] = useState<{ label: string; p50: number; p95: number; p99: number; login: number }[]>([]);
  const raf = useRef(0);
  useEffect(() => () => cancelAnimationFrame(raf.current), []);

  const run = () => {
    const r = simulateLoop(p);
    setResult(r);
    const label = `${p.mode === 'workers' ? `${p.workers} воркер${p.workers === 1 ? '' : 'а'}` : p.mode === 'sync' ? 'главный поток, sync' : 'главный поток, async'} · cost ${p.cost} · ${p.players} игр.`;
    setHistory((h) => [{ label, p50: r.game.p50, p95: r.game.p95, p99: r.game.p99, login: r.login.p50 }, ...h].slice(0, 6));
    const start = performance.now();
    const step = (now: number) => {
      const k = Math.min(1, (now - start) / 1800);
      setProgress(k);
      if (k < 1) raf.current = requestAnimationFrame(step);
    };
    cancelAnimationFrame(raf.current);
    raf.current = requestAnimationFrame(step);
    if (p.mode !== 'workers' && r.game.p95 > 100) win('loop', 'tail');
    if (p.cost >= 10 && r.game.p95 < 20) {
      if (p.mode === 'workers') { win('loop', 'workers'); unlock('unblocker'); }
    }
    play(r.game.p95 > 50 ? 'bad' : 'good');
  };

  return (
    <div class="stack">
      <div class="grid side">
        <div class="stack">
          <div class="panel stack">
            <Seg<HashMode> label="Где считать bcrypt" value={p.mode} onChange={(mode) => setP({ ...p, mode })} options={[{ id: 'sync', label: 'главный поток, sync' }, { id: 'async', label: 'главный поток, async (как в игре)' }, { id: 'workers', label: 'пул воркеров' }]} />
            <label class="small">Игроков: <b>{p.players}</b><input type="range" min="10" max="100" step="5" value={p.players} onInput={(e) => setP({ ...p, players: +(e.target as HTMLInputElement).value })} /></label>
            <label class="small">bcrypt cost: <b>{p.cost}</b> <span class="muted">(≈ {hashMs(p.cost).toFixed(0)} мс CPU на хеш в модели)</span><input type="range" min="4" max="12" value={p.cost} onInput={(e) => setP({ ...p, cost: +(e.target as HTMLInputElement).value })} /></label>
            {p.mode === 'workers' && <label class="small">Воркеров: <b>{p.workers}</b><input type="range" min="1" max="4" value={p.workers} onInput={(e) => setP({ ...p, workers: +(e.target as HTMLInputElement).value })} /></label>}
            {p.mode === 'async' && <label class="small">Порция работы между тиками: <b>{p.sliceMs} мс</b><input type="range" min="2" max="90" value={p.sliceMs} onInput={(e) => setP({ ...p, sliceMs: +(e.target as HTMLInputElement).value })} /></label>}
            <button class="primary" onClick={run}>▶ Прогнать 25 секунд нагрузки</button>
          </div>
          {result && (
            <div class="kpis">
              <div class="kpi"><div class="v">{result.game.p50.toFixed(1)}</div><div class="l">игровые p50, мс</div></div>
              <div class={`kpi ${result.game.p95 > 50 ? 'bad' : 'good'}`}><div class="v">{result.game.p95.toFixed(1)}</div><div class="l">игровые p95, мс</div></div>
              <div class={`kpi ${result.game.p99 > 50 ? 'warn' : ''}`}><div class="v">{result.game.p99.toFixed(1)}</div><div class="l">игровые p99, мс</div></div>
              <div class="kpi"><div class="v">{result.login.p50.toFixed(0)}</div><div class="l">логин p50, мс</div></div>
            </div>
          )}
        </div>
        <div class="stack">
          {result ? <Scatter result={result} progress={progress} /> : <div class="panel small muted">Запусти прогон: точки это ответы на запросы игроков, синие игровые, жёлтые логины, красные игровые дольше 20 мс.</div>}
          {history.length > 0 && (
            <div class="panel tight scroll-x">
              <table class="data">
                <thead><tr><th>Прогон</th><th>p50</th><th>p95</th><th>p99</th><th>логин</th></tr></thead>
                <tbody>{history.map((h, k) => <tr key={k}><td>{h.label}</td><td>{h.p50.toFixed(1)}</td><td style={h.p95 > 50 ? 'color:var(--rose)' : 'color:var(--jade)'}>{h.p95.toFixed(1)}</td><td>{h.p99.toFixed(1)}</td><td>{h.login.toFixed(0)}</td></tr>)}</tbody>
              </table>
            </div>
          )}
        </div>
      </div>
      <RealData>
        <p class="small">Нагрузочный стенд rp-loadtest, 50 игроков, 5 с разгона, 20 с работы, bcrypt cost 10, пул MariaDB 10. CI-прогон 46727528981 (ubuntu-latest, 4 vCPU Xeon 8573C, Node 20):</p>
        <div class="scroll-x">
          <table class="data">
            <thead><tr><th>Режим</th><th>gameplay p50</th><th>p95</th><th>p99</th><th>login p50</th></tr></thead>
            <tbody>
              <tr><td>bcrypt 10, главный поток (как в игре)</td><td>3.0</td><td><b>190</b></td><td>370</td><td>179</td></tr>
              <tr><td>bcrypt 4, главный поток</td><td>2.3</td><td>5.6</td><td>14.4</td><td>4.5</td></tr>
              <tr><td>bcrypt 10, два worker-потока</td><td>2.4</td><td><b>4.8</b></td><td>87.9</td><td>86.7</td></tr>
            </tbody>
          </table>
        </div>
        <p class="small" style="margin:6px 0 0">Повтор на Windows (Ryzen AI 9 HX 370): p95 160 → 8.8 мс. Направление то же, абсолютные цифры другие. Замкнутая модель нагрузки, один прогон на режим.</p>
      </RealData>
      <Theory title="Чем модель отличается от реального теста">
        <p>Симулятор это модель очереди одного потока: детерминированный, с фиксированной стоимостью хеша и без конкуренции за CPU с базой данных. Его цифры показывают механизм, а не повторяют замер. В реальном прогоне с воркерами p99 остался 87.9 мс; автор статьи предполагает, что воркеры конкурируют с базой за CPU во время логинов, но это не проверено. В модели воркеры стоят на отдельных ядрах, поэтому хвоста нет.</p>
        <p class="row" style="margin:0"><GhLink repo="ragemp-rp-server" path="src/server/modules/auth/auth.password.ts" /> <GhLink repo="ragemp-rp-server" path="src/server/modules/auth/bcrypt.worker.ts" /> <GhLink repo="ragemp-rp-server" path="docs/ecosystem-case.md" /></p>
      </Theory>
    </div>
  );
}
