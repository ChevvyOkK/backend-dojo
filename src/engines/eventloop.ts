// Node.js event loop model for CommonJS scripts (not ES modules: there the top level itself runs inside
// a microtask, which changes nextTick vs promise order).
//
// Order: the main script runs to completion; then the nextTick queue is drained, then the V8 microtask
// queue (promise reactions, queueMicrotask) is drained, repeating while new ticks appear. Then the timers
// phase runs expired timers in (due time, creation order); since Node 11 ticks and microtasks are drained
// after EACH timer callback. setTimeout(fn, 0) is clamped to 1 ms.

export type Stmt =
  | { k: 'log'; v: string }
  | { k: 'timeout'; ms: number; body: Stmt[] }
  | { k: 'then'; body: Stmt[]; chain?: Stmt[][] }
  | { k: 'microtask'; body: Stmt[] }
  | { k: 'nextTick'; body: Stmt[] }
  | { k: 'async'; name: string; before: Stmt[]; after: Stmt[] }
  | { k: 'busy'; ms: number; label: string };

export interface LoopFrame {
  stack: string[];
  ticks: string[];
  micro: string[];
  timers: string[];
  output: string[];
  note: string;
  now: number;
}

interface Job { label: string; run: () => void }
interface Timer { due: number; seq: number; label: string; body: Stmt[] }

export function runLoop(program: Stmt[]): { output: string[]; frames: LoopFrame[] } {
  const output: string[] = [];
  const frames: LoopFrame[] = [];
  const ticks: Job[] = [];
  const micro: Job[] = [];
  const timers: Timer[] = [];
  const stack: string[] = [];
  let now = 0;
  let seq = 0;
  let labelN = 0;

  const snap = (note: string) =>
    frames.push({
      stack: [...stack],
      ticks: ticks.map((j) => j.label),
      micro: micro.map((j) => j.label),
      timers: [...timers].sort((a, b) => a.due - b.due || a.seq - b.seq).map((t) => `${t.label} @${t.due}ms`),
      output: [...output],
      note,
      now,
    });

  const describe = (body: Stmt[]): string => {
    const logs = body.filter((s): s is { k: 'log'; v: string } => s.k === 'log').map((s) => s.v);
    return logs.length ? `cb(${logs.join(',')})` : `cb#${++labelN}`;
  };

  const exec = (stmts: Stmt[]) => {
    for (const s of stmts) {
      switch (s.k) {
        case 'log':
          output.push(s.v);
          snap(`console.log('${s.v}') печатает сразу: это синхронный код`);
          break;
        case 'busy':
          now += s.ms;
          snap(`${s.label}: ${s.ms} мс CPU в главном потоке, всё остальное ждёт`);
          break;
        case 'timeout': {
          const t: Timer = { due: now + Math.max(1, s.ms), seq: seq++, label: `setTimeout ${describe(s.body)}`, body: s.body };
          timers.push(t);
          snap(`setTimeout регистрирует таймер на ${Math.max(1, s.ms)} мс (0 округляется до 1): колбэк попадёт в фазу timers`);
          break;
        }
        case 'then': {
          const chain = [s.body, ...(s.chain ?? [])];
          const queueLink = (i: number) => {
            const label = `then ${describe(chain[i])}`;
            micro.push({
              label,
              run: () => {
                exec(chain[i]);
                if (i + 1 < chain.length) {
                  queueLink(i + 1);
                  snap(`промис следующего .then разрешился: его реакция встаёт в конец очереди микрозадач`);
                }
              },
            });
          };
          queueLink(0);
          snap(`Promise.resolve().then(): промис уже разрешён, реакция сразу в очередь микрозадач`);
          break;
        }
        case 'microtask':
          micro.push({ label: `queueMicrotask ${describe(s.body)}`, run: () => exec(s.body) });
          snap('queueMicrotask: в ту же очередь, что и реакции промисов');
          break;
        case 'nextTick':
          ticks.push({ label: `nextTick ${describe(s.body)}`, run: () => exec(s.body) });
          snap('process.nextTick: отдельная очередь Node, она разбирается раньше микрозадач промисов');
          break;
        case 'async':
          stack.push(`${s.name}()`);
          snap(`вызов async-функции ${s.name}: тело до первого await выполняется синхронно`);
          exec(s.before);
          micro.push({ label: `${s.name}: после await`, run: () => { stack.push(`${s.name}() продолжение`); exec(s.after); stack.pop(); } });
          stack.pop();
          snap(`await: ${s.name} приостановлена, продолжение встанет в очередь микрозадач, управление возвращается вызывающему`);
          break;
      }
    }
  };

  const drain = () => {
    while (ticks.length || micro.length) {
      while (ticks.length) {
        const j = ticks.shift()!;
        stack.push(j.label);
        snap(`очередь nextTick: выполняем ${j.label}`);
        j.run();
        stack.pop();
      }
      while (micro.length) {
        const j = micro.shift()!;
        stack.push(j.label);
        snap(`очередь микрозадач: выполняем ${j.label}`);
        j.run();
        stack.pop();
        if (ticks.length) {
          snap('появился nextTick, но микрозадачи разбираются до конца: V8 опустошает свою очередь целиком');
        }
      }
    }
  };

  stack.push('main');
  snap('старт: главный скрипт кладётся на стек вызовов');
  exec(program);
  stack.pop();
  snap('главный скрипт закончился, стек пуст: теперь очереди');
  drain();
  while (timers.length) {
    timers.sort((a, b) => a.due - b.due || a.seq - b.seq);
    const t = timers.shift()!;
    now = Math.max(now, t.due);
    stack.push(t.label);
    snap(`фаза timers (t=${now} мс): ${t.label}`);
    exec(t.body);
    stack.pop();
    drain();
  }
  snap('все очереди пусты: процесс завершается');
  return { output, frames };
}

/** Pretty-prints a program as JavaScript, for the puzzle cards. */
export function printProgram(stmts: Stmt[], indent = ''): string {
  const lines: string[] = [];
  const block = (body: Stmt[]) => printProgram(body, indent + '  ');
  for (const s of stmts) {
    switch (s.k) {
      case 'log': lines.push(`${indent}console.log('${s.v}');`); break;
      case 'busy': lines.push(`${indent}${s.label}; // ${s.ms} мс CPU`); break;
      case 'timeout': lines.push(`${indent}setTimeout(() => {`, block(s.body), `${indent}}, ${s.ms});`); break;
      case 'microtask': lines.push(`${indent}queueMicrotask(() => {`, block(s.body), `${indent}});`); break;
      case 'nextTick': lines.push(`${indent}process.nextTick(() => {`, block(s.body), `${indent}});`); break;
      case 'then': {
        lines.push(`${indent}Promise.resolve().then(() => {`, block(s.body));
        for (const c of s.chain ?? []) lines.push(`${indent}}).then(() => {`, block(c));
        lines.push(`${indent}});`);
        break;
      }
      case 'async':
        lines.push(`${indent}(async function ${s.name}() {`, block(s.before), `${indent}  await null;`, block(s.after), `${indent}})();`);
        break;
    }
  }
  return lines.filter((l) => l !== '').join('\n');
}

const L = (v: string): Stmt => ({ k: 'log', v });

export interface LoopPuzzle { id: string; title: string; program: Stmt[]; hint: string }

export const PUZZLES: LoopPuzzle[] = [
  { id: 'p1', title: 'Разминка', hint: 'Синхронный код всегда первым, таймер последним.', program: [L('A'), { k: 'timeout', ms: 0, body: [L('B')] }, L('C')] },
  { id: 'p2', title: 'Промис против таймера', hint: 'Микрозадачи разбираются до любого таймера, даже с задержкой 0.', program: [{ k: 'timeout', ms: 0, body: [L('A')] }, { k: 'then', body: [L('B')] }, L('C')] },
  { id: 'p3', title: 'nextTick', hint: 'В CommonJS очередь nextTick идёт раньше микрозадач промисов.', program: [{ k: 'timeout', ms: 0, body: [L('A')] }, { k: 'then', body: [L('B')] }, { k: 'nextTick', body: [L('C')] }, L('D')] },
  { id: 'p4', title: 'async/await', hint: 'Тело async-функции до await синхронно, продолжение это микрозадача.', program: [L('1'), { k: 'async', name: 'login', before: [L('2')], after: [L('3')] }, L('4')] },
  { id: 'p5', title: 'Две цепочки', hint: 'Каждый следующий .then встаёт в очередь только после предыдущего: цепочки чередуются.', program: [{ k: 'then', body: [L('a1')], chain: [[L('a2')]] }, { k: 'then', body: [L('b1')], chain: [[L('b2')]] }] },
  { id: 'p6', title: 'Таймеры и микрозадачи между ними', hint: 'С Node 11 после каждого колбэка таймера очереди разбираются полностью.', program: [{ k: 'timeout', ms: 0, body: [L('T1'), { k: 'then', body: [L('P1')] }] }, { k: 'timeout', ms: 0, body: [L('T2')] }] },
  { id: 'p7', title: 'Задержки', hint: 'Таймеры упорядочены по сроку, а не по порядку в коде.', program: [{ k: 'timeout', ms: 10, body: [L('slow')] }, { k: 'timeout', ms: 1, body: [L('fast')] }, { k: 'microtask', body: [L('micro')] }] },
  { id: 'p8', title: 'Босс-задача', hint: 'Разбери очереди по одной. nextTick внутри промиса ждёт конца микрозадач.', program: [
    L('S'),
    { k: 'timeout', ms: 0, body: [L('T'), { k: 'nextTick', body: [L('TN')] }] },
    { k: 'then', body: [L('P'), { k: 'nextTick', body: [L('PN')] }], chain: [[L('P2')]] },
    { k: 'nextTick', body: [L('N'), { k: 'then', body: [L('NP')] }] },
    { k: 'async', name: 'f', before: [L('F1')], after: [L('F2')] },
  ] },
];

export const BLOCKS: { id: string; title: string; make: (v: string) => Stmt }[] = [
  { id: 'log', title: 'console.log', make: (v) => L(v) },
  { id: 'timeout', title: 'setTimeout 0', make: (v) => ({ k: 'timeout', ms: 0, body: [L(v)] }) },
  { id: 'then', title: 'Promise.then', make: (v) => ({ k: 'then', body: [L(v)] }) },
  { id: 'nextTick', title: 'process.nextTick', make: (v) => ({ k: 'nextTick', body: [L(v)] }) },
  { id: 'microtask', title: 'queueMicrotask', make: (v) => ({ k: 'microtask', body: [L(v)] }) },
  { id: 'async', title: 'async + await', make: (v) => ({ k: 'async', name: `fn${v}`, before: [L(`${v}1`)], after: [L(`${v}2`)] }) },
  { id: 'timeoutThen', title: 'then внутри таймера', make: (v) => ({ k: 'timeout', ms: 0, body: [L(`${v}t`), { k: 'then', body: [L(`${v}p`)] }] }) },
  { id: 'thenTimeout', title: 'таймер внутри then', make: (v) => ({ k: 'then', body: [L(`${v}p`), { k: 'timeout', ms: 0, body: [L(`${v}t`)] }] }) },
];
