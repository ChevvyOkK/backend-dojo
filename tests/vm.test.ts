import { describe, expect, it } from 'vitest';
import { assemble, compileSource, formatDis, lex, parse, runSource, SAMPLES, VM, astToText, ScriptError } from '../src/engines/vm';

const out = (src: string, gcStress = false) => {
  const r = runSource(src, { gcStress });
  if (r.error) throw new Error(r.error);
  return r.output.join(' ');
};
const sample = (id: string) => SAMPLES.find((s) => s.id === id)!.src;

describe('MiniScript teaching VM', () => {
  it('disassembles print 1 + 2 exactly like miniscript --dis', () => {
    const { proto } = compileSource('print 1 + 2;');
    expect(formatDis(proto).split('\n').slice(0, 4)).toEqual([
      '0000    1  CONSTANT 0 (1)',
      '0003    1  CONSTANT 1 (2)',
      '0006    1  ADD',
      '0007    1  PRINT',
    ]);
  });

  it('Pratt parser: precedence and left associativity', () => {
    expect(out(sample('arith'))).toBe('7 9 3');
    expect(out('print -2 * 3 + 10 % 4;')).toBe('-4');
    expect(out('print 1 < 2 and 2 < 3 or false;')).toBe('true');
    expect(astToText(parse(lex('print 1 + 2 * 3;')))).toBe('Print\n  Binary +\n    Number 1\n    Binary *\n      Number 2\n      Number 3');
  });

  it('control flow and locals', () => {
    expect(out(sample('loop'))).toBe('6');
    expect(out('let x = 1; { let x = 2; print x; } print x;')).toBe('2 1');
    expect(out('if false { print 1; } else if true { print 2; } else { print 3; }')).toBe('2');
  });

  it('closures capture variables, not values; two closures share one upvalue', () => {
    expect(out(sample('counter'))).toBe('1 2 1');
    expect(out(sample('shared'))).toBe('2');
    expect(out('fn adder(n) { return fn(x) { return x + n; }; } let add5 = adder(5); print add5(10);')).toBe('15');
  });

  it('closing an upvalue happens when the declaring function returns', () => {
    const { proto } = compileSource(sample('counter'));
    const vm = new VM(proto);
    vm.run();
    const closes = vm.events.filter((e) => e.kind === 'closeUpvalue');
    expect(closes.length).toBe(2); // one per makeCounter() call
  });

  it('recursion and natives', () => {
    expect(out(sample('fib'))).toBe('55');
    expect(out('let l = [1, 2]; push(l, 3); print len(l); print l;')).toBe('3 [1, 2, 3]');
    expect(out('print "a" + 1;')).toBe('a1');
  });

  it('mark-and-sweep frees unreachable lists and keeps reachable ones', () => {
    const { proto } = compileSource(sample('garbage'));
    const vm = new VM(proto, { gcThreshold: 1_000_000 });
    vm.run();
    expect(vm.output).toEqual(['[3, 9]']);
    const r = vm.collect();
    expect(r.freed.length).toBeGreaterThan(0);
    // after the program the stack is empty, but the global `keep` still holds [3, 9]
    expect(vm.heap.some((o) => o.type === 'list' && o.items[0] === 3)).toBe(true);
  });

  it('gc-stress (collect at every safe point) does not change any program output', () => {
    for (const s of SAMPLES) expect(out(s.src, true), s.id).toBe(out(s.src));
  });

  it('reports parse errors with a position', () => {
    expect(() => parse(lex('let = 3;'))).toThrow(ScriptError);
    expect(() => parse(lex('print (1 + 2;'))).toThrow(/ожидалось '\)'/);
    expect(runSource('print nope;').error).toMatch(/неизвестная переменная 'nope'/);
  });

  it('assembler: stack order of SUB is a - b where b is on top', () => {
    const proto = assemble([{ op: 'CONSTANT', arg: 0 }, { op: 'CONSTANT', arg: 1 }, { op: 'SUB' }, { op: 'PRINT' }], [10, 3]);
    const vm = new VM(proto);
    vm.run();
    expect(vm.output).toEqual(['7']);
  });
});
