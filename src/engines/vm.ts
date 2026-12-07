// A teaching-size MiniScript: lexer → Pratt parser → AST → bytecode compiler → stack VM with
// clox-style upvalues and a mark-and-sweep collector that runs only at safe points (between
// instructions). Opcode names and operand widths follow MiniScript's docs/bytecode.md.
// Subset: numbers, strings, booleans, nil, let, assignment, arithmetic, comparisons, and/or, print,
// if/else, while, fn (declarations and anonymous), return, calls, lists, indexing, len/push/str.

// ---------------------------------------------------------------- lexer
export type TokType = 'num' | 'str' | 'ident' | 'kw' | 'op' | 'punct' | 'eof';
export interface Token { type: TokType; text: string; line: number; col: number }
const KEYWORDS = new Set(['let', 'fn', 'if', 'else', 'while', 'for', 'in', 'return', 'break', 'continue', 'true', 'false', 'nil', 'and', 'or', 'print']);

export class ScriptError extends Error {
  constructor(message: string, public line: number, public col = 0) { super(message); }
}

export function lex(src: string): Token[] {
  const out: Token[] = [];
  let i = 0, line = 1, col = 1;
  const adv = () => { const c = src[i++]; if (c === '\n') { line++; col = 1; } else col++; return c; };
  while (i < src.length) {
    const c = src[i];
    if (c === ' ' || c === '\t' || c === '\r' || c === '\n') { adv(); continue; }
    if (c === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') adv(); continue; }
    const l = line, cl = col;
    if (/[0-9]/.test(c)) {
      let s = '';
      while (i < src.length && /[0-9.]/.test(src[i])) s += adv();
      out.push({ type: 'num', text: s, line: l, col: cl });
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      let s = '';
      while (i < src.length && /[A-Za-z0-9_]/.test(src[i])) s += adv();
      out.push({ type: KEYWORDS.has(s) ? 'kw' : 'ident', text: s, line: l, col: cl });
      continue;
    }
    if (c === '"') {
      adv();
      let s = '';
      while (i < src.length && src[i] !== '"') s += adv();
      if (i >= src.length) throw new ScriptError('незакрытая строка', l, cl);
      adv();
      out.push({ type: 'str', text: s, line: l, col: cl });
      continue;
    }
    const two = src.slice(i, i + 2);
    if (['==', '!=', '<=', '>='].includes(two)) { adv(); adv(); out.push({ type: 'op', text: two, line: l, col: cl }); continue; }
    if ('+-*/%=<>!'.includes(c)) { adv(); out.push({ type: 'op', text: c, line: l, col: cl }); continue; }
    if ('(){}[],;'.includes(c)) { adv(); out.push({ type: 'punct', text: c, line: l, col: cl }); continue; }
    throw new ScriptError(`неожиданный символ '${c}'`, l, cl);
  }
  out.push({ type: 'eof', text: '', line, col });
  return out;
}

// ---------------------------------------------------------------- AST
export type Expr =
  | { k: 'num'; v: number; line: number }
  | { k: 'str'; v: string; line: number }
  | { k: 'lit'; v: boolean | null; line: number }
  | { k: 'var'; name: string; line: number }
  | { k: 'assign'; name: string; value: Expr; line: number }
  | { k: 'setIndex'; obj: Expr; index: Expr; value: Expr; line: number }
  | { k: 'unary'; op: string; e: Expr; line: number }
  | { k: 'binary'; op: string; l: Expr; r: Expr; line: number }
  | { k: 'logical'; op: 'and' | 'or'; l: Expr; r: Expr; line: number }
  | { k: 'call'; callee: Expr; args: Expr[]; line: number }
  | { k: 'index'; obj: Expr; index: Expr; line: number }
  | { k: 'list'; items: Expr[]; line: number }
  | { k: 'fn'; name: string; params: string[]; body: Stmt[]; line: number };

export type Stmt =
  | { k: 'let'; name: string; init: Expr | null; line: number }
  | { k: 'print'; e: Expr; line: number }
  | { k: 'expr'; e: Expr; line: number }
  | { k: 'block'; body: Stmt[]; line: number }
  | { k: 'if'; cond: Expr; then: Stmt[]; else: Stmt[] | null; line: number }
  | { k: 'while'; cond: Expr; body: Stmt[]; line: number }
  | { k: 'return'; e: Expr | null; line: number }
  | { k: 'fnDecl'; fn: Extract<Expr, { k: 'fn' }>; line: number };

// Precedence, low to high (MiniScript docs/language.md).
const PREC = { none: 0, assign: 1, or: 2, and: 3, equality: 4, comparison: 5, term: 6, factor: 7, unary: 8, call: 9 } as const;
const INFIX: Record<string, number> = {
  or: PREC.or, and: PREC.and, '==': PREC.equality, '!=': PREC.equality,
  '<': PREC.comparison, '<=': PREC.comparison, '>': PREC.comparison, '>=': PREC.comparison,
  '+': PREC.term, '-': PREC.term, '*': PREC.factor, '/': PREC.factor, '%': PREC.factor, '(': PREC.call, '[': PREC.call,
};

export function parse(tokens: Token[]): Stmt[] {
  let p = 0;
  const peek = () => tokens[p];
  const at = (text: string) => peek().text === text && peek().type !== 'str';
  const next = () => tokens[p++];
  const expect = (text: string, what: string) => {
    if (!at(text)) throw new ScriptError(`ожидалось '${text}' ${what}, а встретилось '${peek().text || 'конец'}'`, peek().line, peek().col);
    return next();
  };
  const ident = (what: string) => {
    if (peek().type !== 'ident') throw new ScriptError(`ожидалось имя ${what}`, peek().line, peek().col);
    return next().text;
  };

  const block = (): Stmt[] => {
    expect('{', 'перед телом блока');
    const body: Stmt[] = [];
    while (!at('}') && peek().type !== 'eof') body.push(statement());
    expect('}', 'после блока');
    return body;
  };

  const fnRest = (name: string, line: number): Extract<Expr, { k: 'fn' }> => {
    expect('(', 'после fn');
    const params: string[] = [];
    if (!at(')')) do params.push(ident('параметра')); while (at(',') && next());
    expect(')', 'после параметров');
    return { k: 'fn', name, params, body: block(), line };
  };

  // Pratt: parse a prefix, then keep absorbing infix operators that bind at least as tightly as `min`.
  const expression = (min: number = PREC.assign): Expr => {
    const t = next();
    let left: Expr;
    if (t.type === 'num') left = { k: 'num', v: Number(t.text), line: t.line };
    else if (t.type === 'str') left = { k: 'str', v: t.text, line: t.line };
    else if (t.text === 'true' || t.text === 'false') left = { k: 'lit', v: t.text === 'true', line: t.line };
    else if (t.text === 'nil') left = { k: 'lit', v: null, line: t.line };
    else if (t.type === 'ident') left = { k: 'var', name: t.text, line: t.line };
    else if (t.text === '(') { left = expression(); expect(')', 'после выражения'); }
    else if (t.text === '-' || t.text === '!') left = { k: 'unary', op: t.text, e: expression(PREC.unary), line: t.line };
    else if (t.text === '[') {
      const items: Expr[] = [];
      if (!at(']')) do items.push(expression()); while (at(',') && next());
      expect(']', 'после списка');
      left = { k: 'list', items, line: t.line };
    } else if (t.text === 'fn') left = fnRest('<анонимная>', t.line);
    else throw new ScriptError(`ожидалось выражение, а встретилось '${t.text || 'конец'}'`, t.line, t.col);

    for (;;) {
      const op = peek();
      if (op.text === '=' && min <= PREC.assign && op.type === 'op') {
        next();
        const value = expression(PREC.assign); // right-associative
        if (left.k === 'var') left = { k: 'assign', name: left.name, value, line: op.line };
        else if (left.k === 'index') left = { k: 'setIndex', obj: left.obj, index: left.index, value, line: op.line };
        else throw new ScriptError('слева от = должна быть переменная', op.line, op.col);
        continue;
      }
      const prec = op.type === 'str' ? undefined : INFIX[op.text];
      if (prec === undefined || prec < min || (op.type !== 'op' && op.type !== 'kw' && op.text !== '(' && op.text !== '[')) break;
      next();
      if (op.text === '(') {
        const args: Expr[] = [];
        if (!at(')')) do args.push(expression()); while (at(',') && next());
        expect(')', 'после аргументов');
        left = { k: 'call', callee: left, args, line: op.line };
      } else if (op.text === '[') {
        const index = expression();
        expect(']', 'после индекса');
        left = { k: 'index', obj: left, index, line: op.line };
      } else if (op.text === 'and' || op.text === 'or') {
        left = { k: 'logical', op: op.text, l: left, r: expression(prec + 1), line: op.line };
      } else {
        left = { k: 'binary', op: op.text, l: left, r: expression(prec + 1), line: op.line }; // +1: left-associative
      }
    }
    return left;
  };

  const statement = (): Stmt => {
    const t = peek();
    if (t.text === 'let' && t.type === 'kw') {
      next();
      const name = ident('переменной');
      let init: Expr | null = null;
      if (at('=')) { next(); init = expression(); }
      expect(';', 'после объявления');
      return { k: 'let', name, init, line: t.line };
    }
    if (t.text === 'fn' && t.type === 'kw' && tokens[p + 1]?.type === 'ident') {
      next();
      const name = ident('функции');
      return { k: 'fnDecl', fn: fnRest(name, t.line), line: t.line };
    }
    if (t.text === 'print' && t.type === 'kw') { next(); const e = expression(); expect(';', 'после print'); return { k: 'print', e, line: t.line }; }
    if (t.text === 'if' && t.type === 'kw') {
      next();
      const cond = expression();
      const then = block();
      let els: Stmt[] | null = null;
      if (at('else')) { next(); els = at('if') ? [statement()] : block(); }
      return { k: 'if', cond, then, else: els, line: t.line };
    }
    if (t.text === 'while' && t.type === 'kw') { next(); const cond = expression(); return { k: 'while', cond, body: block(), line: t.line }; }
    if (t.text === 'return' && t.type === 'kw') {
      next();
      const e = at(';') ? null : expression();
      expect(';', 'после return');
      return { k: 'return', e, line: t.line };
    }
    if (['for', 'break', 'continue'].includes(t.text) && t.type === 'kw') throw new ScriptError(`'${t.text}' есть в MiniScript, но не в этой учебной версии`, t.line, t.col);
    if (t.text === '{') return { k: 'block', body: block(), line: t.line };
    const e = expression();
    expect(';', 'после выражения');
    return { k: 'expr', e, line: t.line };
  };

  const out: Stmt[] = [];
  while (peek().type !== 'eof') out.push(statement());
  return out;
}

// ---------------------------------------------------------------- bytecode
export const OP = {
  CONSTANT: 0, NIL: 1, TRUE: 2, FALSE: 3, POP: 4, GET_LOCAL: 5, SET_LOCAL: 6, GET_GLOBAL: 7, DEFINE_GLOBAL: 8, SET_GLOBAL: 9,
  GET_UPVALUE: 10, SET_UPVALUE: 11, ADD: 12, SUB: 13, MUL: 14, DIV: 15, MOD: 16, EQ: 17, NE: 18, LT: 19, LE: 20, GT: 21, GE: 22,
  NEG: 23, NOT: 24, PRINT: 25, JUMP: 26, JUMP_IF_FALSE: 27, JUMP_IF_TRUE: 28, LOOP: 29, CALL: 30, CLOSURE: 31, CLOSE_UPVALUE: 32,
  RETURN: 33, BUILD_LIST: 34, GET_INDEX: 35, SET_INDEX: 36,
} as const;
export type OpName = keyof typeof OP;
export const OP_NAMES = Object.keys(OP) as OpName[];
const U8_OPS = new Set<number>([OP.GET_LOCAL, OP.SET_LOCAL, OP.GET_UPVALUE, OP.SET_UPVALUE, OP.CALL]);
const U16_OPS = new Set<number>([OP.CONSTANT, OP.GET_GLOBAL, OP.DEFINE_GLOBAL, OP.SET_GLOBAL, OP.JUMP, OP.JUMP_IF_FALSE, OP.JUMP_IF_TRUE, OP.LOOP, OP.BUILD_LIST]);

export interface FnProto { name: string; arity: number; code: number[]; lines: number[]; constants: Value[]; upvalueCount: number }

export type Value = number | string | boolean | null | Obj;
export type Obj = ClosureObj | UpvalueObj | ListObj | NativeObj | FnObj;
interface ObjBase { id: number; marked: boolean }
export interface FnObj extends ObjBase { type: 'function'; proto: FnProto }
export interface ClosureObj extends ObjBase { type: 'closure'; proto: FnProto; upvalues: UpvalueObj[] }
export interface UpvalueObj extends ObjBase { type: 'upvalue'; slot: number | null; closed: Value }
export interface ListObj extends ObjBase { type: 'list'; items: Value[] }
export interface NativeObj extends ObjBase { type: 'native'; name: string; fn: (args: Value[], vm: VM) => Value }

const isObj = (v: Value): v is Obj => typeof v === 'object' && v !== null;

interface Local { name: string; depth: number; captured: boolean }
interface FnCompiler { proto: FnProto; locals: Local[]; upvalues: { index: number; isLocal: boolean }[]; depth: number; enclosing: FnCompiler | null }

export function compile(program: Stmt[]): FnProto {
  const script: FnCompiler = { proto: { name: '<script>', arity: 0, code: [], lines: [], constants: [], upvalueCount: 0 }, locals: [{ name: '', depth: 0, captured: false }], upvalues: [], depth: 0, enclosing: null };
  let c = script;
  let line = 1;
  const emit = (...bytes: number[]) => { for (const b of bytes) { c.proto.code.push(b); c.proto.lines.push(line); } };
  const u16 = (n: number) => [(n >> 8) & 0xff, n & 0xff];
  const constant = (v: Value) => {
    const idx = c.proto.constants.findIndex((x) => x === v && !isObj(x));
    if (idx >= 0) return idx;
    c.proto.constants.push(v);
    return c.proto.constants.length - 1;
  };
  const jump = (op: number) => { emit(op, 0xff, 0xff); return c.proto.code.length - 2; };
  const patch = (at: number) => {
    const off = c.proto.code.length - at - 2;
    c.proto.code[at] = (off >> 8) & 0xff;
    c.proto.code[at + 1] = off & 0xff;
  };
  const loop = (start: number) => { emit(OP.LOOP); const off = c.proto.code.length - start + 2; emit(...u16(off)); };

  const resolveLocal = (fc: FnCompiler, name: string) => {
    for (let i = fc.locals.length - 1; i >= 0; i--) if (fc.locals[i].name === name) return i;
    return -1;
  };
  const addUpvalue = (fc: FnCompiler, index: number, isLocal: boolean) => {
    const found = fc.upvalues.findIndex((u) => u.index === index && u.isLocal === isLocal);
    if (found >= 0) return found;
    fc.upvalues.push({ index, isLocal });
    fc.proto.upvalueCount = fc.upvalues.length;
    return fc.upvalues.length - 1;
  };
  const resolveUpvalue = (fc: FnCompiler, name: string): number => {
    if (!fc.enclosing) return -1;
    const local = resolveLocal(fc.enclosing, name);
    if (local >= 0) { fc.enclosing.locals[local].captured = true; return addUpvalue(fc, local, true); }
    const up = resolveUpvalue(fc.enclosing, name);
    return up >= 0 ? addUpvalue(fc, up, false) : -1;
  };

  const beginScope = () => { c.depth++; };
  const endScope = () => {
    c.depth--;
    while (c.locals.length && c.locals[c.locals.length - 1].depth > c.depth) {
      emit(c.locals[c.locals.length - 1].captured ? OP.CLOSE_UPVALUE : OP.POP);
      c.locals.pop();
    }
  };
  const declare = (name: string) => {
    if (c.depth === 0) return false;
    c.locals.push({ name, depth: c.depth, captured: false });
    return true;
  };

  const fn = (f: Extract<Expr, { k: 'fn' }>) => {
    const fc: FnCompiler = { proto: { name: f.name, arity: f.params.length, code: [], lines: [], constants: [], upvalueCount: 0 }, locals: [{ name: '', depth: 0, captured: false }], upvalues: [], depth: 1, enclosing: c };
    c = fc;
    for (const p of f.params) c.locals.push({ name: p, depth: 1, captured: false });
    for (const s of f.body) stmt(s);
    emit(OP.NIL, OP.RETURN);
    c = fc.enclosing!;
    line = f.line;
    const fnObj: FnObj = { id: 0, marked: false, type: 'function', proto: fc.proto };
    c.proto.constants.push(fnObj);
    emit(OP.CLOSURE, ...u16(c.proto.constants.length - 1));
    for (const u of fc.upvalues) emit(u.isLocal ? 1 : 0, u.index);
  };

  const getVar = (name: string) => {
    let i = resolveLocal(c, name);
    if (i >= 0) return emit(OP.GET_LOCAL, i);
    i = resolveUpvalue(c, name);
    if (i >= 0) return emit(OP.GET_UPVALUE, i);
    emit(OP.GET_GLOBAL, ...u16(constant(name)));
  };
  const setVar = (name: string) => {
    let i = resolveLocal(c, name);
    if (i >= 0) return emit(OP.SET_LOCAL, i);
    i = resolveUpvalue(c, name);
    if (i >= 0) return emit(OP.SET_UPVALUE, i);
    emit(OP.SET_GLOBAL, ...u16(constant(name)));
  };

  const BIN: Record<string, number> = { '+': OP.ADD, '-': OP.SUB, '*': OP.MUL, '/': OP.DIV, '%': OP.MOD, '==': OP.EQ, '!=': OP.NE, '<': OP.LT, '<=': OP.LE, '>': OP.GT, '>=': OP.GE };

  const expr = (e: Expr) => {
    line = e.line;
    switch (e.k) {
      case 'num': case 'str': emit(OP.CONSTANT, ...u16(constant(e.v))); break;
      case 'lit': emit(e.v === true ? OP.TRUE : e.v === false ? OP.FALSE : OP.NIL); break;
      case 'var': getVar(e.name); break;
      case 'assign': expr(e.value); line = e.line; setVar(e.name); break;
      case 'unary': expr(e.e); line = e.line; emit(e.op === '-' ? OP.NEG : OP.NOT); break;
      case 'binary': expr(e.l); expr(e.r); line = e.line; emit(BIN[e.op]); break;
      case 'logical': {
        expr(e.l);
        line = e.line;
        const j = jump(e.op === 'and' ? OP.JUMP_IF_FALSE : OP.JUMP_IF_TRUE);
        emit(OP.POP);
        expr(e.r);
        patch(j);
        break;
      }
      case 'call': expr(e.callee); for (const a of e.args) expr(a); line = e.line; emit(OP.CALL, e.args.length); break;
      case 'index': expr(e.obj); expr(e.index); line = e.line; emit(OP.GET_INDEX); break;
      case 'setIndex': expr(e.obj); expr(e.index); expr(e.value); line = e.line; emit(OP.SET_INDEX); break;
      case 'list': for (const it of e.items) expr(it); line = e.line; emit(OP.BUILD_LIST, ...u16(e.items.length)); break;
      case 'fn': fn(e); break;
    }
  };

  const stmt = (s: Stmt) => {
    line = s.line;
    switch (s.k) {
      case 'let':
        if (s.init) expr(s.init); else emit(OP.NIL);
        line = s.line;
        if (!declare(s.name)) emit(OP.DEFINE_GLOBAL, ...u16(constant(s.name)));
        break;
      case 'fnDecl':
        // Declare first so the function can call itself recursively.
        if (c.depth > 0) { declare(s.fn.name); fn(s.fn); } else { fn(s.fn); emit(OP.DEFINE_GLOBAL, ...u16(constant(s.fn.name))); }
        break;
      case 'print': expr(s.e); line = s.line; emit(OP.PRINT); break;
      case 'expr': expr(s.e); emit(OP.POP); break;
      case 'block': beginScope(); s.body.forEach(stmt); endScope(); break;
      case 'if': {
        expr(s.cond);
        const elseJ = jump(OP.JUMP_IF_FALSE);
        emit(OP.POP);
        beginScope(); s.then.forEach(stmt); endScope();
        const endJ = jump(OP.JUMP);
        patch(elseJ);
        emit(OP.POP);
        if (s.else) { beginScope(); s.else.forEach(stmt); endScope(); }
        patch(endJ);
        break;
      }
      case 'while': {
        const start = c.proto.code.length;
        expr(s.cond);
        const exit = jump(OP.JUMP_IF_FALSE);
        emit(OP.POP);
        beginScope(); s.body.forEach(stmt); endScope();
        loop(start);
        patch(exit);
        emit(OP.POP);
        break;
      }
      case 'return':
        if (c === script) throw new ScriptError('return вне функции', s.line);
        if (s.e) expr(s.e); else emit(OP.NIL);
        emit(OP.RETURN);
        break;
    }
  };

  program.forEach(stmt);
  emit(OP.NIL, OP.RETURN);
  return script.proto;
}

export interface DisLine { offset: number; line: number; text: string; width: number }

export function disassemble(proto: FnProto): DisLine[] {
  const out: DisLine[] = [];
  const code = proto.code;
  let i = 0;
  while (i < code.length) {
    const op = code[i];
    const name = OP_NAMES[op] ?? `?${op}`;
    let text: string = name;
    let w = 1;
    const u16at = (k: number) => (code[k] << 8) | code[k + 1];
    if (U8_OPS.has(op)) { text = `${name} ${code[i + 1]}`; w = 2; }
    else if (U16_OPS.has(op)) {
      const n = u16at(i + 1);
      w = 3;
      if (op === OP.JUMP || op === OP.JUMP_IF_FALSE || op === OP.JUMP_IF_TRUE) text = `${name} ${n} (→ ${String(i + 3 + n).padStart(4, '0')})`;
      else if (op === OP.LOOP) text = `${name} ${n} (→ ${String(i + 3 - n).padStart(4, '0')})`;
      else if (op === OP.BUILD_LIST) text = `${name} ${n}`;
      else text = `${name} ${n} (${show(proto.constants[n])})`;
    } else if (op === OP.CLOSURE) {
      const n = u16at(i + 1);
      const fnc = proto.constants[n] as FnObj;
      w = 3 + 2 * fnc.proto.upvalueCount;
      const pairs: string[] = [];
      for (let k = 0; k < fnc.proto.upvalueCount; k++) pairs.push(`${code[i + 3 + 2 * k] ? 'local' : 'upvalue'} ${code[i + 4 + 2 * k]}`);
      text = `${name} ${n} (fn ${fnc.proto.name})${pairs.length ? ' | ' + pairs.join(', ') : ''}`;
    }
    out.push({ offset: i, line: proto.lines[i], text, width: w });
    i += w;
  }
  return out;
}

export function formatDis(proto: FnProto): string {
  return disassemble(proto).map((d) => `${String(d.offset).padStart(4, '0')} ${String(d.line).padStart(4, ' ')}  ${d.text}`).join('\n');
}

export function allProtos(proto: FnProto): FnProto[] {
  const out = [proto];
  for (const c of proto.constants) if (isObj(c) && c.type === 'function') out.push(...allProtos(c.proto));
  return out;
}

export function show(v: Value): string {
  if (v === null) return 'nil';
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(+v.toFixed(6));
  if (typeof v === 'string') return v;
  if (typeof v === 'boolean') return String(v);
  switch (v.type) {
    case 'closure': return `<fn ${v.proto.name}>`;
    case 'function': return `<fn ${v.proto.name}>`;
    case 'native': return `<native ${v.name}>`;
    case 'upvalue': return '<upvalue>';
    case 'list': return `[${v.items.map((x) => (typeof x === 'string' ? `"${x}"` : show(x))).join(', ')}]`;
  }
}

// ---------------------------------------------------------------- VM
export interface CallFrame { closure: ClosureObj; ip: number; base: number }
export interface GcReport { roots: number[]; marked: number[]; freed: number[]; before: number; after: number }
export type VmEvent = { kind: 'closeUpvalue'; id: number; value: string } | { kind: 'gc'; report: GcReport } | { kind: 'alloc'; id: number; type: string };

export class VM {
  stack: Value[] = [];
  frames: CallFrame[] = [];
  globals = new Map<string, Value>();
  openUpvalues: UpvalueObj[] = []; // sorted by stack slot, highest first (like clox's linked list)
  heap: Obj[] = [];
  output: string[] = [];
  nextId = 1;
  nextGc: number;
  gcStress: boolean;
  events: VmEvent[] = [];
  lastGc: GcReport | null = null;
  done = false;
  error: string | null = null;
  steps = 0;

  constructor(script: FnProto, opts: { gcStress?: boolean; gcThreshold?: number } = {}) {
    this.gcStress = !!opts.gcStress;
    this.nextGc = opts.gcThreshold ?? 8;
    const native = (name: string, fn: NativeObj['fn']) => this.globals.set(name, { id: 0, marked: true, type: 'native', name, fn });
    native('len', (a) => { const x = a[0]; if (isObj(x) && x.type === 'list') return x.items.length; if (typeof x === 'string') return x.length; throw new Error('len: нужен список или строка'); });
    native('push', (a) => { const x = a[0]; if (!(isObj(x) && x.type === 'list')) throw new Error('push: нужен список'); x.items.push(a[1]); return null; });
    native('str', (a) => show(a[0]));
    const closure = this.alloc<ClosureObj>({ type: 'closure', proto: script, upvalues: [] });
    this.stack.push(closure);
    this.frames.push({ closure, ip: 0, base: 0 });
  }

  alloc<T extends Obj>(o: Omit<T, 'id' | 'marked'>): T {
    const obj = { ...o, id: this.nextId++, marked: false } as T;
    this.heap.push(obj);
    this.events.push({ kind: 'alloc', id: obj.id, type: obj.type });
    return obj;
  }

  get frame(): CallFrame { return this.frames[this.frames.length - 1]; }

  /** Currently executing instruction offset and its prototype. */
  where(): { proto: FnProto; ip: number } { return { proto: this.frame.closure.proto, ip: this.frame.ip }; }

  private readByte() { const f = this.frame; return f.closure.proto.code[f.ip++]; }
  private readU16() { const hi = this.readByte(); return (hi << 8) | this.readByte(); }
  private pop(): Value { if (this.stack.length === 0) throw new Error('стек пуст (stack underflow)'); return this.stack.pop()!; }
  private peek(d = 0): Value { return this.stack[this.stack.length - 1 - d]; }

  private captureUpvalue(slot: number): UpvalueObj {
    // The list is sorted by slot, highest first: walk while the slot is above ours.
    let i = 0;
    while (i < this.openUpvalues.length && this.openUpvalues[i].slot! > slot) i++;
    if (i < this.openUpvalues.length && this.openUpvalues[i].slot === slot) return this.openUpvalues[i]; // share it
    const up = this.alloc<UpvalueObj>({ type: 'upvalue', slot, closed: null });
    this.openUpvalues.splice(i, 0, up);
    return up;
  }

  private closeUpvalues(fromSlot: number) {
    while (this.openUpvalues.length && this.openUpvalues[0].slot! >= fromSlot) {
      const up = this.openUpvalues.shift()!;
      up.closed = this.stack[up.slot!];
      up.slot = null;
      this.events.push({ kind: 'closeUpvalue', id: up.id, value: show(up.closed) });
    }
  }

  upvalueValue(u: UpvalueObj): Value { return u.slot === null ? u.closed : this.stack[u.slot]; }

  private truthy(v: Value) { return v !== null && v !== false; }

  private num(v: Value, op: string): number {
    if (typeof v !== 'number') throw new Error(`операнды ${op} должны быть числами, а не ${show(v)}`);
    return v;
  }

  // ---- GC: mark from roots with a gray stack, then sweep the heap list.
  collect(): GcReport {
    const before = this.heap.length;
    for (const o of this.heap) o.marked = false;
    const gray: Obj[] = [];
    const roots: number[] = [];
    const mark = (v: Value, root = false) => {
      if (!isObj(v) || v.type === 'native' || v.type === 'function' || v.marked) return;
      v.marked = true;
      if (root) roots.push(v.id);
      gray.push(v);
    };
    this.stack.forEach((v) => mark(v, true));
    this.globals.forEach((v) => mark(v, true));
    this.frames.forEach((f) => mark(f.closure, true));
    this.openUpvalues.forEach((u) => mark(u, true));
    while (gray.length) {
      const o = gray.pop()!;
      if (o.type === 'closure') o.upvalues.forEach((u) => mark(u));
      else if (o.type === 'upvalue') { if (o.slot === null) mark(o.closed); }
      else if (o.type === 'list') o.items.forEach((x) => mark(x));
    }
    const marked = this.heap.filter((o) => o.marked).map((o) => o.id);
    const freed = this.heap.filter((o) => !o.marked).map((o) => o.id);
    this.heap = this.heap.filter((o) => o.marked);
    this.nextGc = Math.max(8, this.heap.length * 2);
    const report = { roots: [...new Set(roots)], marked, freed, before, after: this.heap.length };
    this.lastGc = report;
    this.events.push({ kind: 'gc', report });
    return report;
  }

  /** Executes one instruction. GC runs only here, before the instruction: a safe point. */
  step(): void {
    if (this.done) return;
    try {
      if (this.gcStress || this.heap.length >= this.nextGc) this.collect();
      this.steps++;
      this.exec();
    } catch (e) {
      const { proto, ip } = this.where();
      this.error = `${(e as Error).message} (строка ${proto.lines[Math.max(0, ip - 1)] ?? '?'})`;
      this.done = true;
    }
  }

  run(maxSteps = 200000): void {
    while (!this.done && maxSteps-- > 0) this.step();
    if (!this.done) { this.error = 'слишком много шагов (бесконечный цикл?)'; this.done = true; }
  }

  private exec(): void {
    const op = this.readByte();
    const f = this.frame;
    switch (op) {
      case OP.CONSTANT: this.stack.push(f.closure.proto.constants[this.readU16()]); break;
      case OP.NIL: this.stack.push(null); break;
      case OP.TRUE: this.stack.push(true); break;
      case OP.FALSE: this.stack.push(false); break;
      case OP.POP: this.pop(); break;
      case OP.GET_LOCAL: this.stack.push(this.stack[f.base + this.readByte()]); break;
      case OP.SET_LOCAL: this.stack[f.base + this.readByte()] = this.peek(); break;
      case OP.GET_GLOBAL: {
        const name = f.closure.proto.constants[this.readU16()] as string;
        if (!this.globals.has(name)) throw new Error(`неизвестная переменная '${name}'`);
        this.stack.push(this.globals.get(name)!);
        break;
      }
      case OP.DEFINE_GLOBAL: this.globals.set(f.closure.proto.constants[this.readU16()] as string, this.pop()); break;
      case OP.SET_GLOBAL: {
        const name = f.closure.proto.constants[this.readU16()] as string;
        if (!this.globals.has(name)) throw new Error(`присваивание необъявленной переменной '${name}'`);
        this.globals.set(name, this.peek());
        break;
      }
      case OP.GET_UPVALUE: this.stack.push(this.upvalueValue(f.closure.upvalues[this.readByte()])); break;
      case OP.SET_UPVALUE: {
        const u = f.closure.upvalues[this.readByte()];
        if (u.slot === null) u.closed = this.peek(); else this.stack[u.slot] = this.peek();
        break;
      }
      case OP.ADD: {
        const b = this.pop(), a = this.pop();
        if (typeof a === 'string' || typeof b === 'string') this.stack.push(show(a) + show(b));
        else this.stack.push(this.num(a, '+') + this.num(b, '+'));
        break;
      }
      case OP.SUB: { const b = this.num(this.pop(), '-'), a = this.num(this.pop(), '-'); this.stack.push(a - b); break; }
      case OP.MUL: { const b = this.num(this.pop(), '*'), a = this.num(this.pop(), '*'); this.stack.push(a * b); break; }
      case OP.DIV: { const b = this.num(this.pop(), '/'), a = this.num(this.pop(), '/'); if (b === 0) throw new Error('деление на ноль'); this.stack.push(a / b); break; }
      case OP.MOD: { const b = this.num(this.pop(), '%'), a = this.num(this.pop(), '%'); this.stack.push(a % b); break; }
      case OP.EQ: { const b = this.pop(), a = this.pop(); this.stack.push(a === b); break; }
      case OP.NE: { const b = this.pop(), a = this.pop(); this.stack.push(a !== b); break; }
      case OP.LT: { const b = this.num(this.pop(), '<'), a = this.num(this.pop(), '<'); this.stack.push(a < b); break; }
      case OP.LE: { const b = this.num(this.pop(), '<='), a = this.num(this.pop(), '<='); this.stack.push(a <= b); break; }
      case OP.GT: { const b = this.num(this.pop(), '>'), a = this.num(this.pop(), '>'); this.stack.push(a > b); break; }
      case OP.GE: { const b = this.num(this.pop(), '>='), a = this.num(this.pop(), '>='); this.stack.push(a >= b); break; }
      case OP.NEG: this.stack.push(-this.num(this.pop(), 'унарного -')); break;
      case OP.NOT: this.stack.push(!this.truthy(this.pop())); break;
      case OP.PRINT: this.output.push(show(this.pop())); break;
      case OP.JUMP: { const off = this.readU16(); f.ip += off; break; }
      case OP.JUMP_IF_FALSE: { const off = this.readU16(); if (!this.truthy(this.peek())) f.ip += off; break; }
      case OP.JUMP_IF_TRUE: { const off = this.readU16(); if (this.truthy(this.peek())) f.ip += off; break; }
      case OP.LOOP: { const off = this.readU16(); f.ip -= off; break; }
      case OP.CALL: {
        const argc = this.readByte();
        const callee = this.peek(argc);
        if (isObj(callee) && callee.type === 'closure') {
          if (argc !== callee.proto.arity) throw new Error(`${callee.proto.name} ждёт ${callee.proto.arity} аргумент(а), передано ${argc}`);
          if (this.frames.length >= 64) throw new Error('слишком глубокая рекурсия');
          this.frames.push({ closure: callee, ip: 0, base: this.stack.length - argc - 1 });
        } else if (isObj(callee) && callee.type === 'native') {
          const args = this.stack.splice(this.stack.length - argc, argc);
          this.pop();
          this.stack.push(callee.fn(args, this));
        } else throw new Error(`вызвать можно только функцию, а не ${show(callee)}`);
        break;
      }
      case OP.CLOSURE: {
        const fnObj = f.closure.proto.constants[this.readU16()] as FnObj;
        const ups: UpvalueObj[] = [];
        for (let i = 0; i < fnObj.proto.upvalueCount; i++) {
          const isLocal = this.readByte();
          const index = this.readByte();
          ups.push(isLocal ? this.captureUpvalue(f.base + index) : f.closure.upvalues[index]);
        }
        this.stack.push(this.alloc<ClosureObj>({ type: 'closure', proto: fnObj.proto, upvalues: ups }));
        break;
      }
      case OP.CLOSE_UPVALUE: this.closeUpvalues(this.stack.length - 1); this.pop(); break;
      case OP.RETURN: {
        const result = this.pop();
        this.closeUpvalues(f.base);
        this.frames.pop();
        this.stack.length = f.base;
        if (this.frames.length === 0) { this.done = true; return; }
        this.stack.push(result);
        break;
      }
      case OP.BUILD_LIST: {
        const n = this.readU16();
        const items = this.stack.splice(this.stack.length - n, n);
        this.stack.push(this.alloc<ListObj>({ type: 'list', items }));
        break;
      }
      case OP.GET_INDEX: {
        const idx = this.pop(), obj = this.pop();
        if (!(isObj(obj) && obj.type === 'list')) throw new Error('индексировать можно только список');
        const i = this.num(idx, '[]');
        if (i < 0 || i >= obj.items.length || !Number.isInteger(i)) throw new Error(`индекс ${i} вне списка длины ${obj.items.length}`);
        this.stack.push(obj.items[i]);
        break;
      }
      case OP.SET_INDEX: {
        const v = this.pop(), idx = this.pop(), obj = this.pop();
        if (!(isObj(obj) && obj.type === 'list')) throw new Error('индексировать можно только список');
        const i = this.num(idx, '[]');
        if (i < 0 || i >= obj.items.length || !Number.isInteger(i)) throw new Error(`индекс ${i} вне списка длины ${obj.items.length}`);
        obj.items[i] = v;
        this.stack.push(v);
        break;
      }
      default: throw new Error(`неизвестный опкод ${op}`);
    }
  }
}

export function compileSource(src: string): { tokens: Token[]; ast: Stmt[]; proto: FnProto } {
  const tokens = lex(src);
  const ast = parse(tokens);
  return { tokens, ast, proto: compile(ast) };
}

export function runSource(src: string, opts: { gcStress?: boolean } = {}): { output: string[]; error: string | null; vm: VM } {
  const { proto } = compileSource(src);
  const vm = new VM(proto, opts);
  vm.run();
  return { output: vm.output, error: vm.error, vm };
}

/** Assembles a flat list of simple instructions (for the assembler puzzles). */
export function assemble(instrs: { op: OpName; arg?: number }[], constants: Value[]): FnProto {
  const code: number[] = [];
  const lines: number[] = [];
  for (const ins of instrs) {
    code.push(OP[ins.op]);
    lines.push(1);
    if (ins.op === 'CONSTANT') { code.push(0, ins.arg ?? 0); lines.push(1, 1); }
  }
  code.push(OP.NIL, OP.RETURN);
  lines.push(1, 1);
  return { name: '<asm>', arity: 0, code, lines, constants, upvalueCount: 0 };
}

export function astToText(stmts: Stmt[]): string {
  const lines: string[] = [];
  const e = (x: Expr, d: number): void => {
    const pad = '  '.repeat(d);
    switch (x.k) {
      case 'num': lines.push(`${pad}Number ${x.v}`); break;
      case 'str': lines.push(`${pad}String "${x.v}"`); break;
      case 'lit': lines.push(`${pad}Literal ${x.v === null ? 'nil' : x.v}`); break;
      case 'var': lines.push(`${pad}Variable ${x.name}`); break;
      case 'assign': lines.push(`${pad}Assign ${x.name}`); e(x.value, d + 1); break;
      case 'setIndex': lines.push(`${pad}SetIndex`); e(x.obj, d + 1); e(x.index, d + 1); e(x.value, d + 1); break;
      case 'unary': lines.push(`${pad}Unary ${x.op}`); e(x.e, d + 1); break;
      case 'binary': lines.push(`${pad}Binary ${x.op}`); e(x.l, d + 1); e(x.r, d + 1); break;
      case 'logical': lines.push(`${pad}Logical ${x.op}`); e(x.l, d + 1); e(x.r, d + 1); break;
      case 'call': lines.push(`${pad}Call (${x.args.length})`); e(x.callee, d + 1); x.args.forEach((a) => e(a, d + 1)); break;
      case 'index': lines.push(`${pad}Index`); e(x.obj, d + 1); e(x.index, d + 1); break;
      case 'list': lines.push(`${pad}List [${x.items.length}]`); x.items.forEach((a) => e(a, d + 1)); break;
      case 'fn': lines.push(`${pad}Function ${x.name}(${x.params.join(', ')})`); x.body.forEach((st) => s(st, d + 1)); break;
    }
  };
  const s = (x: Stmt, d: number): void => {
    const pad = '  '.repeat(d);
    switch (x.k) {
      case 'let': lines.push(`${pad}Let ${x.name}`); if (x.init) e(x.init, d + 1); break;
      case 'print': lines.push(`${pad}Print`); e(x.e, d + 1); break;
      case 'expr': lines.push(`${pad}ExprStmt`); e(x.e, d + 1); break;
      case 'block': lines.push(`${pad}Block`); x.body.forEach((st) => s(st, d + 1)); break;
      case 'if': lines.push(`${pad}If`); e(x.cond, d + 1); lines.push(`${pad}  then`); x.then.forEach((st) => s(st, d + 2)); if (x.else) { lines.push(`${pad}  else`); x.else.forEach((st) => s(st, d + 2)); } break;
      case 'while': lines.push(`${pad}While`); e(x.cond, d + 1); x.body.forEach((st) => s(st, d + 1)); break;
      case 'return': lines.push(`${pad}Return`); if (x.e) e(x.e, d + 1); break;
      case 'fnDecl': lines.push(`${pad}FnDecl ${x.fn.name}(${x.fn.params.join(', ')})`); x.fn.body.forEach((st) => s(st, d + 1)); break;
    }
  };
  stmts.forEach((x) => s(x, 0));
  return lines.join('\n');
}

export const SAMPLES: { id: string; title: string; src: string }[] = [
  { id: 'arith', title: 'Арифметика и приоритеты', src: 'print 1 + 2 * 3;\nprint (1 + 2) * 3;\nprint 10 - 4 - 3;' },
  { id: 'loop', title: 'Цикл и условие', src: 'let i = 1;\nlet sum = 0;\nwhile i <= 5 {\n  if i % 2 == 0 { sum = sum + i; }\n  i = i + 1;\n}\nprint sum;' },
  { id: 'counter', title: 'Замыкание: счётчик', src: '// Closures capture variables, not values.\nfn makeCounter() {\n  let count = 0;\n  return fn() {\n    count = count + 1;\n    return count;\n  };\n}\nlet a = makeCounter();\nlet b = makeCounter();\nprint a();\nprint a();\nprint b();' },
  { id: 'shared', title: 'Два замыкания, одна переменная', src: 'fn pair() {\n  let n = 0;\n  let inc = fn() { n = n + 1; return n; };\n  let get = fn() { return n; };\n  return [inc, get];\n}\nlet p = pair();\nlet inc = p[0];\nlet get = p[1];\ninc();\ninc();\nprint get();' },
  { id: 'garbage', title: 'Мусор для GC', src: '// each iteration allocates a list that nobody keeps\nlet keep = [0];\nlet i = 0;\nwhile i < 6 {\n  let tmp = [i, i * i];\n  if i == 3 { keep = tmp; }\n  i = i + 1;\n}\nprint keep;' },
  { id: 'fib', title: 'Рекурсия: fib', src: 'fn fib(n) {\n  if n < 2 { return n; }\n  return fib(n - 1) + fib(n - 2);\n}\nprint fib(10);' },
];
