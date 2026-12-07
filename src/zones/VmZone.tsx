import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { allProtos, assemble, astToText, compileSource, disassemble, show, ScriptError, SAMPLES, VM, type FnProto, type Obj, type OpName, type Token, type Value } from '../engines/vm';
import { BossQuiz, ChallengeList, GhLink, RealData, Tabs, Theory, ZoneHeader, win } from '../ui/common';
import { awardXp, unlock } from '../core/game';
import { play } from '../core/sound';

type Tab = 'pipeline' | 'run' | 'asm' | 'goals' | 'boss';

export function VmZone() {
  const [tab, setTab] = useState<Tab>('pipeline');
  const [src, setSrc] = useState(SAMPLES[0].src);
  return (
    <div>
      <ZoneHeader zone="vm" />
      <Tabs tabs={[{ id: 'pipeline', label: 'Текст → байткод' }, { id: 'run', label: 'VM по шагам и GC' }, { id: 'asm', label: 'Ассемблер' }, { id: 'goals', label: 'Испытания' }, { id: 'boss', label: 'Босс' }]} value={tab} onChange={setTab} />
      {(tab === 'pipeline' || tab === 'run') && <SampleBar src={src} setSrc={setSrc} />}
      {tab === 'pipeline' && <Pipeline src={src} />}
      {tab === 'run' && <Stepper src={src} />}
      {tab === 'asm' && <Assembler />}
      {tab === 'goals' && <ChallengeList zone="vm" />}
      {tab === 'boss' && <BossQuiz zone="vm" />}
    </div>
  );
}

function SampleBar({ src, setSrc }: { src: string; setSrc: (s: string) => void }) {
  return (
    <div class="panel stack" style="margin-bottom:12px">
      <div class="row">
        <label class="small muted" for="sample">Пример:</label>
        <select id="sample" style="width:auto;flex:1" onChange={(e) => { const s = SAMPLES.find((x) => x.id === (e.target as HTMLSelectElement).value); if (s) setSrc(s.src); }}>
          <option value="">— выбрать —</option>
          {SAMPLES.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
        </select>
      </div>
      <textarea aria-label="Программа на MiniScript" rows={Math.min(14, Math.max(4, src.split('\n').length + 1))} value={src} spellcheck={false} onInput={(e) => setSrc((e.target as HTMLTextAreaElement).value)} />
      <span class="tiny dim">Подмножество MiniScript: let, fn, замыкания, if/else, while, return, списки, print, len/push/str. Без for/break/continue.</span>
    </div>
  );
}

const TOK_COLOR: Record<Token['type'], string> = { num: '#ffb627', str: '#39d0a3', ident: '#ece6da', kw: '#ff5a36', op: '#5aa9e6', punct: '#9aa3ab', eof: '#6c757d' };

function useCompiled(src: string) {
  return useMemo(() => {
    try {
      return { ok: true as const, ...compileSource(src) };
    } catch (e) {
      const err = e as ScriptError;
      return { ok: false as const, error: `${err.message}${err.line ? ` (строка ${err.line}${err.col ? `, столбец ${err.col}` : ''})` : ''}` };
    }
  }, [src]);
}

function Pipeline({ src }: { src: string }) {
  const c = useCompiled(src);
  if (!c.ok) return <div class="callout bad">Ошибка: {c.error}</div>;
  const protos = allProtos(c.proto);
  return (
    <div class="grid two">
      <div class="stack">
        <div class="panel">
          <h3>1. Лексер → токены <span class="tag">{c.tokens.length - 1}</span></h3>
          <div class="row" style="gap:4px">
            {c.tokens.filter((t) => t.type !== 'eof').map((t, i) => (
              <span key={i} class="tag mono" title={`${t.type} · строка ${t.line}`} style={`color:${TOK_COLOR[t.type]};border-color:${TOK_COLOR[t.type]}55`}>{t.type === 'str' ? `"${t.text}"` : t.text}</span>
            ))}
          </div>
        </div>
        <div class="panel">
          <h3>2. Pratt-парсер → AST</h3>
          <pre class="log" style="max-height:340px">{astToText(c.ast)}</pre>
        </div>
      </div>
      <div class="panel">
        <h3>3. Компилятор → байткод</h3>
        {protos.map((p, i) => (
          <div key={i} style="margin-bottom:10px">
            <div class="tiny mono" style="color:var(--seal)">== {p.name} == {p.arity ? `арность ${p.arity}` : ''} {p.upvalueCount ? `· upvalue: ${p.upvalueCount}` : ''}</div>
            <pre class="log" style="max-height:none">{disassemble(p).map((d) => `${String(d.offset).padStart(4, '0')} ${String(d.line).padStart(4, ' ')}  ${d.text}`).join('\n')}</pre>
          </div>
        ))}
        <p class="tiny dim" style="margin:0">Формат как у <code>miniscript --dis</code>: смещение в байтах, строка исходника, опкод и операнды. <code>JUMP_IF_FALSE</code> не снимает значение, поэтому за ним идёт <code>POP</code>.</p>
      </div>
      <Theory title="Как Pratt-парсер разбирает приоритеты">
        <p>У каждого токена есть префиксное правило (число, имя, унарный минус, скобка, <code>fn</code>, <code>[</code>) и, возможно, инфиксное с приоритетом. Разбор с минимальным приоритетом <code>p</code>: прочитать префикс, затем, пока следующий оператор связывает не слабее <code>p</code>, поглотить его и разобрать правый операнд с приоритетом на ступень выше. «На ступень выше» даёт левую ассоциативность: <code>10 - 4 - 3</code> это <code>(10 - 4) - 3</code>. Присваивание правоассоциативно, поэтому правая часть разбирается с тем же приоритетом.</p>
        <p style="margin:0">В настоящем MiniScript после ошибки парсер синхронизируется (panic mode): пропускает токены до <code>;</code> или начала инструкции и продолжает, чтобы показать все ошибки сразу. Здесь разбор останавливается на первой. <GhLink repo="miniscript" path="src/parser.cpp" /></p>
      </Theory>
    </div>
  );
}

function objLabel(o: Obj, vm: VM): string {
  switch (o.type) {
    case 'closure': return `closure ${o.proto.name}${o.upvalues.length ? ` ↑${o.upvalues.map((u) => `#${u.id}`).join(',')}` : ''}`;
    case 'upvalue': return o.slot === null ? `upvalue закрыт = ${show(o.closed)}` : `upvalue открыт → слот ${o.slot} (${show(vm.stack[o.slot])})`;
    case 'list': return `list ${show(o)}`;
    default: return o.type;
  }
}

function valueLabel(v: Value): string {
  if (typeof v === 'object' && v !== null && 'id' in v && v.id) return `${show(v)} #${v.id}`;
  return typeof v === 'string' ? `"${v}"` : show(v);
}

function Stepper({ src }: { src: string }) {
  const c = useCompiled(src);
  const vmRef = useRef<VM | null>(null);
  const [, setVer] = useState(0);
  const [stress, setStress] = useState(false);
  const [freed, setFreed] = useState<{ id: number; label: string }[]>([]);
  const srcRef = useRef('');
  const listRef = useRef<HTMLOListElement>(null);
  const bump = () => setVer((v) => v + 1);
  useEffect(() => {
    const ol = listRef.current;
    const cur = ol?.querySelector('li.cur') as HTMLElement | null;
    if (ol && cur) ol.scrollTop = Math.max(0, cur.offsetTop - ol.offsetTop - ol.clientHeight / 2);
  });

  const reset = (gcStress = stress) => {
    if (!c.ok) return;
    vmRef.current = new VM(c.proto, { gcStress });
    setFreed([]);
    bump();
  };
  if (c.ok && (srcRef.current !== src || !vmRef.current)) {
    srcRef.current = src;
    vmRef.current = new VM(c.proto, { gcStress: stress });
  }
  if (!c.ok) return <div class="callout bad">Ошибка: {c.error}</div>;
  const vm = vmRef.current!;

  const afterSteps = (beforeEvents: number) => {
    const evs = vm.events.slice(beforeEvents);
    const closed = evs.some((e) => e.kind === 'closeUpvalue');
    const gcs = evs.filter((e) => e.kind === 'gc');
    if (closed) { win('vm', 'closure'); play('good'); }
    const lastGc = gcs[gcs.length - 1];
    if (lastGc && lastGc.kind === 'gc' && lastGc.report.freed.length) {
      win('vm', 'gc');
      unlock('collector');
    }
    bump();
  };
  const step = (n: number) => {
    const before = vm.events.length;
    const heapBefore = new Map(vm.heap.map((o) => [o.id, objLabel(o, vm)]));
    for (let i = 0; i < n && !vm.done; i++) vm.step();
    const gone = [...heapBefore.keys()].filter((id) => !vm.heap.some((o) => o.id === id));
    if (gone.length) setFreed(gone.map((id) => ({ id, label: heapBefore.get(id)! })));
    afterSteps(before);
  };
  const gcNow = () => {
    const before = vm.events.length;
    const heapBefore = new Map(vm.heap.map((o) => [o.id, objLabel(o, vm)]));
    const r = vm.collect();
    setFreed(r.freed.map((id) => ({ id, label: heapBefore.get(id)! })));
    play(r.freed.length ? 'good' : 'click');
    afterSteps(before);
  };

  const { proto, ip } = vm.done ? { proto: c.proto, ip: -1 } : vm.where();
  const dis = disassemble(proto);
  const bases = new Set(vm.frames.map((f) => f.base));
  const gc = vm.lastGc;
  const recentEvents = vm.events.filter((e) => e.kind !== 'alloc').slice(-6);

  return (
    <div class="grid side">
      <div class="stack">
        <div class="sim-controls">
          <button class="primary" onClick={() => step(1)} disabled={vm.done}>Шаг</button>
          <button onClick={() => step(10)} disabled={vm.done}>×10</button>
          <button onClick={() => step(100000)} disabled={vm.done}>До конца</button>
          <button onClick={() => reset()}>↺ Сброс</button>
          <button class="good" onClick={gcNow}>🧹 GC сейчас</button>
          <label class="toggle small" style="padding:6px 8px"><input type="checkbox" checked={stress} onChange={(e) => { const v = (e.target as HTMLInputElement).checked; setStress(v); reset(v); }} /><span>--gc-stress</span></label>
        </div>
        <div class="panel tight">
          <div class="row between"><b class="small mono">{vm.done ? 'программа завершена' : `== ${proto.name} ==`}</b><span class="tag">шагов: {vm.steps}</span></div>
          <ol ref={listRef} class="prog" style="max-height:300px;overflow:auto;position:relative">
            {dis.map((d) => (
              <li key={d.offset} class={d.offset === ip ? 'cur' : d.offset < ip ? 'done' : ''}>{String(d.offset).padStart(4, '0')} {String(d.line).padStart(3, ' ')}  {d.text}</li>
            ))}
          </ol>
        </div>
        <div class="panel tight">
          <div class="tiny mono dim">ВЫВОД</div>
          <div class="mono small">{vm.output.length ? vm.output.join('\n') : <span class="dim">—</span>}</div>
          {vm.error && <div class="callout bad small" style="margin-top:6px">Ошибка выполнения: {vm.error}</div>}
        </div>
        {recentEvents.length > 0 && (
          <div class="log" style="max-height:120px">
            {recentEvents.map((e, i) => e.kind === 'closeUpvalue'
              ? <div key={i} class="info">upvalue #{e.id} закрыт: значение {e.value} скопировано внутрь, указатель больше не смотрит на стек</div>
              : e.kind === 'gc' ? <div key={i} class="block">GC: корней {e.report.roots.length}, помечено {e.report.marked.length}, освобождено {e.report.freed.length} ({e.report.before} → {e.report.after})</div> : null)}
          </div>
        )}
      </div>
      <div class="stack">
        <div class="panel tight">
          <div class="tiny mono dim">СТЕК ЗНАЧЕНИЙ (низ → верх) · кадры: {vm.frames.map((f) => f.closure.proto.name).join(' → ') || '—'}</div>
          <div class="stack" style="gap:3px;margin-top:6px">
            {vm.stack.length === 0 && <span class="dim tiny">пусто</span>}
            {vm.stack.map((v, i) => (
              <div key={i} class="row mono small" style={`gap:6px;${bases.has(i) ? 'border-top:1px dashed var(--seal);padding-top:3px' : ''}`}>
                <span class="dim" style="width:22px">{i}</span>
                <span class="tag" style={vm.openUpvalues.some((u) => u.slot === i) ? 'border-color:var(--jade);color:var(--jade)' : ''}>{valueLabel(v)}</span>
                {vm.openUpvalues.filter((u) => u.slot === i).map((u) => <span key={u.id} class="tiny" style="color:var(--jade)">← upvalue #{u.id}</span>)}
              </div>
            ))}
          </div>
        </div>
        <div class="panel tight">
          <div class="tiny mono dim">ГЛОБАЛЬНЫЕ</div>
          <div class="row mono small" style="gap:4px;margin-top:4px">
            {[...vm.globals.entries()].filter(([, v]) => !(typeof v === 'object' && v?.type === 'native')).map(([k, v]) => <span key={k} class="tag">{k} = {valueLabel(v)}</span>)}
          </div>
        </div>
        <div class="panel tight">
          <div class="row between"><span class="tiny mono dim">КУЧА · объектов {vm.heap.length} · следующий GC при {vm.nextGc}</span></div>
          <div class="stack" style="gap:3px;margin-top:6px">
            {vm.heap.map((o) => {
              const isRoot = gc?.roots.includes(o.id);
              return (
                <div key={o.id} class="mono tiny pop" style={`padding:3px 6px;border-radius:5px;border:1px solid ${isRoot ? 'var(--amber)' : gc?.marked.includes(o.id) ? 'rgba(57,208,163,.6)' : 'var(--line)'}`}>
                  #{o.id} {objLabel(o, vm)} {isRoot && <span style="color:var(--amber)">· корень</span>}
                </div>
              );
            })}
            {freed.map((f) => <div key={`f${f.id}`} class="mono tiny shake" style="padding:3px 6px;border-radius:5px;border:1px dashed var(--rose);color:var(--rose);text-decoration:line-through">#{f.id} {f.label} · освобождён</div>)}
          </div>
          <p class="tiny dim" style="margin:6px 0 0">Жёлтая рамка: корень (стек, глобальные, кадры, открытые upvalue). Зелёная: достижим от корней. Остальное sweep освобождает.</p>
        </div>
      </div>
      <Theory title="Upvalue и mark-and-sweep, как в MiniScript">
        <p><b>Открытый upvalue</b> указывает прямо на слот стека, пока функция, объявившая переменную, жива. На <code>RETURN</code> или <code>CLOSE_UPVALUE</code> значение копируется внутрь upvalue, и он «закрывается». Список открытых upvalue отсортирован по слоту, поэтому два замыкания над одной переменной находят и делят один объект: попробуй пример «Два замыкания, одна переменная».</p>
        <p><b>GC</b> помечает всё достижимое от корней (серым стеком, без рекурсии) и освобождает остальное. Сборка идёт только перед инструкцией, в safe point, когда все живые значения уже лежат в корнях. Порог здесь max(8, live × 2) объектов, в MiniScript max(1024, live × 2). <code>--gc-stress</code> собирает в каждой safe point: пропущенный корень проявился бы сразу, а не раз на миллион запусков. В этой учебной VM функции лежат в константах и не считаются объектами кучи.</p>
        <p class="row" style="margin:0"><GhLink repo="miniscript" path="src/vm.cpp" /> <GhLink repo="miniscript" path="src/vm_value.cpp" /> <GhLink repo="miniscript" path="docs/review-M5.md" /></p>
      </Theory>
      <RealData>
        <p class="small" style="margin:0">Бенчмарки MiniScript в CI (лучшее из 3): fib(30) 644 → 149 мс (4.3x), цикл 3M 409 → 162 (2.5x), замыкания 1M 236 → 74 (3.2x), quicksort 20k 192 → 71 (2.7x), а склейка строк 20k 14 против 16 мс (0.9x): обе реализации копируют строку при каждом <code>s = s + "x"</code>. CI гоняет все примеры под <code>--gc-stress</code> и сравнивает вывод с golden-файлами.</p>
      </RealData>
    </div>
  );
}

interface AsmPuzzle { id: string; title: string; consts: number[]; target: string; hint: string }
const ASM_PUZZLES: AsmPuzzle[] = [
  { id: 'a1', title: 'Напечатай 7', consts: [7], target: '7', hint: 'CONSTANT кладёт значение на стек, PRINT снимает и печатает.' },
  { id: 'a2', title: '(2 + 3) × 4 = 20', consts: [2, 3, 4], target: '20', hint: 'Стековая машина: сначала операнды, потом операция. Скобки превращаются в порядок инструкций.' },
  { id: 'a3', title: '42 из 6 и 7', consts: [6, 7], target: '42', hint: 'Одно умножение.' },
  { id: 'a4', title: '1 − 2 − 3 = −4', consts: [1, 2, 3], target: '-4', hint: 'SUB делает a − b, где b на вершине. Левая ассоциативность: (1 − 2) − 3.' },
  { id: 'a5', title: 'Минус десять из 3 и 7', consts: [3, 7], target: '-10', hint: 'NEG меняет знак вершины.' },
  { id: 'a6', title: 'Напечатай true из 5 и 3', consts: [5, 3], target: 'true', hint: 'Сравнения кладут bool.' },
];
const ASM_OPS: OpName[] = ['ADD', 'SUB', 'MUL', 'DIV', 'MOD', 'NEG', 'GT', 'LT', 'EQ', 'NOT', 'PRINT', 'POP'];

function Assembler() {
  const [pi, setPi] = useState(0);
  const [prog, setProg] = useState<{ op: OpName; arg?: number }[]>([]);
  const [result, setResult] = useState<{ output: string[]; error: string | null; trace: string[] } | null>(null);
  const [solved, setSolved] = useState<Set<string>>(new Set());
  const pz = ASM_PUZZLES[pi];
  const proto: FnProto = useMemo(() => assemble(prog, pz.consts), [prog, pi]);

  const run = () => {
    const vm = new VM(proto);
    const trace: string[] = [];
    let guard = 0;
    while (!vm.done && guard++ < 200) {
      const { ip } = vm.where();
      const d = disassemble(proto).find((x) => x.offset === ip);
      vm.step();
      if (d && !['NIL', 'RETURN'].includes(d.text)) trace.push(`${d.text.padEnd(18, ' ')} стек: [${vm.stack.slice(1).map(show).join(', ')}]`);
    }
    const r = { output: vm.output, error: vm.error, trace };
    setResult(r);
    const ok = !r.error && r.output.length === 1 && r.output[0] === pz.target;
    if (ok) {
      play('good');
      if (!solved.has(pz.id)) {
        awardXp(15, 'Байткод работает');
        const next = new Set(solved).add(pz.id);
        setSolved(next);
        if (pz.id !== 'a1') { win('vm', 'asm'); unlock('compiler'); }
      }
    } else play('bad');
  };

  return (
    <div class="grid side">
      <div class="stack">
        <div class="row">{ASM_PUZZLES.map((p, k) => <button key={p.id} class="small" style={k === pi ? 'border-color:var(--paper)' : ''} onClick={() => { setPi(k); setProg([]); setResult(null); }}>{solved.has(p.id) ? '★' : k + 1}</button>)}</div>
        <div class="panel stack">
          <b>{pz.title}</b>
          <span class="small muted">Цель: программа печатает ровно <code>{pz.target}</code>. Константы: {pz.consts.join(', ')}.</span>
          <div class="row">
            {pz.consts.map((v, k) => <button key={k} class="small mono" onClick={() => { setProg([...prog, { op: 'CONSTANT', arg: k }]); setResult(null); play('click'); }}>CONSTANT {k} ({v})</button>)}
          </div>
          <div class="row">
            {ASM_OPS.map((op) => <button key={op} class="small mono" onClick={() => { setProg([...prog, { op }]); setResult(null); play('click'); }}>{op}</button>)}
          </div>
          <pre class="log" style="max-height:none;min-height:80px">{disassemble(proto).map((d) => `${String(d.offset).padStart(4, '0')}  ${d.text}`).join('\n')}</pre>
          <div class="row">
            <button class="primary" onClick={run} disabled={!prog.length}>▶ Выполнить</button>
            <button onClick={() => { setProg(prog.slice(0, -1)); setResult(null); }} disabled={!prog.length}>⌫</button>
            <button onClick={() => { setProg([]); setResult(null); }}>Очистить</button>
          </div>
        </div>
      </div>
      <div class="stack">
        {result ? (
          <div class={`callout ${!result.error && result.output.join() === pz.target ? 'good' : 'bad'} pop`}>
            <pre class="mono small" style="margin:0 0 6px;white-space:pre-wrap">{result.trace.join('\n')}</pre>
            <p style="margin:0">Вывод: <b class="mono">{result.output.join(' ') || '—'}</b> {result.error && <>· ошибка: {result.error}</>}</p>
            {result.output.join() !== pz.target && <p class="small" style="margin:6px 0 0">Подсказка: {pz.hint}</p>}
          </div>
        ) : <div class="panel small muted">Собери инструкции и выполни. В конце компилятор всегда дописывает <code>NIL</code> и <code>RETURN</code>: так завершается любая функция MiniScript.</div>}
      </div>
    </div>
  );
}
