import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  ACC_ROW_ID, STRATEGIES, allDone, canStep, checkInvariants, cloneBank, createBank, dataOk, exploreAll, opSql, step,
  type AccId, type BankState, type ExploreResult, type Strategy, type Transfer,
} from '../engines/bank';
import { SCENARIOS, createIso, isoCanStep, isoStep, runScenario, stmtSql, type AnomalyId, type DbEngine, type IsoState, type Level } from '../engines/isolation';
import { BossQuiz, ChallengeList, GhLink, RealData, Seg, Tabs, Theory, ZoneHeader, win } from '../ui/common';
import { bump, unlock, awardXp } from '../core/game';
import { play } from '../core/sound';

type Scn = 'double' | 'opposite';
const SCN: Record<Scn, { title: string; transfers: Transfer[]; text: string }> = {
  double: {
    title: 'Двойной клик',
    transfers: [{ from: 'A', to: 'B', amount: 80 }, { from: 'A', to: 'B', amount: 80 }],
    text: 'Читер дважды за миллисекунду шлёт «перевести 80» со счёта A (баланс 100). Пройти должен ровно один перевод.',
  },
  opposite: {
    title: 'Встречные переводы',
    transfers: [{ from: 'A', to: 'B', amount: 30 }, { from: 'B', to: 'A', amount: 20 }],
    text: 'A переводит B 30, а B в тот же момент переводит A 20. Классический рецепт deadlock.',
  },
};
const INIT: Record<AccId, number> = { A: 100, B: 100 };

export function BankZone() {
  const [tab, setTab] = useState<'sim' | 'iso' | 'goals' | 'boss'>('sim');
  return (
    <div>
      <ZoneHeader zone="bank" />
      <Tabs
        tabs={[
          { id: 'sim', label: 'Переводы' },
          { id: 'iso', label: 'Песочница изоляции' },
          { id: 'goals', label: 'Испытания' },
          { id: 'boss', label: 'Босс' },
        ]}
        value={tab}
        onChange={setTab}
      />
      {tab === 'sim' && <TransferSim />}
      {tab === 'iso' && <IsolationSandbox />}
      {tab === 'goals' && <ChallengeList zone="bank" />}
      {tab === 'boss' && <BossQuiz zone="bank" />}
    </div>
  );
}

function TransferSim() {
  const [scn, setScn] = useState<Scn>('double');
  const [strategy, setStrategy] = useState<Strategy>('naive');
  const [bank, setBank] = useState<BankState>(() => createBank(INIT, SCN.double.transfers, 'naive'));
  const [usedAuto, setUsedAuto] = useState(false);
  const [explore, setExplore] = useState<ExploreResult | null>(null);
  const [flash, setFlash] = useState<AccId | null>(null);
  const playing = useRef<number | null>(null);
  const logRef = useRef<HTMLDivElement>(null);

  const reset = (sc = scn, st = strategy) => {
    if (playing.current) clearInterval(playing.current);
    playing.current = null;
    setBank(createBank(INIT, SCN[sc].transfers, st));
    setUsedAuto(false);
    setExplore(null);
  };
  useEffect(() => () => { if (playing.current) clearInterval(playing.current); }, []);
  useEffect(() => { logRef.current?.scrollTo(0, logRef.current.scrollHeight); }, [bank]);

  const doStep = (i: number, auto = false) => {
    setBank((prev) => {
      if (!canStep(prev, i)) return prev;
      const next = cloneBank(prev);
      next.log = [...prev.log];
      const beforeA = prev.rows.A.committed, beforeB = prev.rows.B.committed;
      const deadlocksBefore = prev.deadlocks;
      step(next, i);
      if (next.rows.A.committed !== beforeA) setFlash('A');
      else if (next.rows.B.committed !== beforeB) setFlash('B');
      if (next.deadlocks > deadlocksBefore) {
        play('bad');
        unlock('deadlock');
      } else play('click');
      if (allDone(next)) onFinished(next, auto || usedAuto);
      return next;
    });
  };

  const onFinished = (s: BankState, auto: boolean) => {
    const inv = checkInvariants(s);
    if (!dataOk(inv)) {
      play('bad');
      if (!auto && strategy === 'naive' && scn === 'double' && !inv.ledger) {
        unlock('duper');
        win('bank', 'dupe');
      }
    }
  };

  const playSchedule = (schedule: number[]) => {
    reset();
    setUsedAuto(true);
    let k = 0;
    playing.current = window.setInterval(() => {
      if (k >= schedule.length) {
        clearInterval(playing.current!);
        playing.current = null;
        // finish remaining statements
        setBank((prev) => {
          const next = cloneBank(prev);
          next.log = [...prev.log];
          let guard = 0;
          while (!allDone(next) && guard++ < 100) for (let i = 0; i < next.txs.length; i++) if (canStep(next, i)) step(next, i);
          if (allDone(next)) onFinished(next, true);
          return next;
        });
        return;
      }
      doStep(schedule[k++], true);
    }, 420);
  };

  const runExplore = () => {
    const r = exploreAll(INIT, SCN[scn].transfers, strategy);
    setExplore(r);
    unlock('model-checker');
    bump('explore');
    if (r.violations === 0) {
      if (scn === 'double') win('bank', 'ledger');
      if (scn === 'opposite' && r.deadlocks === 0) win('bank', 'deadlock');
      play('good');
    } else play('bad');
  };

  const inv = checkInvariants(bank);
  const done = allDone(bank);
  const total = bank.rows.A.committed + bank.rows.B.committed;

  return (
    <div class="stack">
      <div class="panel stack">
        <div class="row">
          <Seg label="Сценарий" value={scn} onChange={(v) => { setScn(v); reset(v, strategy); }} options={(Object.keys(SCN) as Scn[]).map((k) => ({ id: k, label: SCN[k].title }))} />
        </div>
        <p class="small muted" style="margin:0">{SCN[scn].text}</p>
        <label class="small muted" for="strategy">Стратегия обработчика перевода</label>
        <select id="strategy" value={strategy} onChange={(e) => { const v = (e.target as HTMLSelectElement).value as Strategy; setStrategy(v); reset(scn, v); }}>
          {STRATEGIES.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
        </select>
      </div>

      <div class="grid side">
        <div class="stack">
          <div class="accounts">
            {(['A', 'B'] as AccId[]).map((a) => {
              const r = bank.rows[a];
              return (
                <div key={`${a}-${flash === a ? bank.log.length : 0}`} class={`account ${flash === a ? 'flash' : ''}`}>
                  {r.lock !== null && <span class={`lock t${r.lock + 1}`}>🔒 T{r.lock + 1}</span>}
                  <div class="tiny muted mono">счёт {a} · id={ACC_ROW_ID[a]}</div>
                  <div class="bal">{r.committed}</div>
                  <div class="pending">{r.pending ? `T${r.pending.tx + 1} пишет → ${r.pending.value}` : ' '}</div>
                </div>
              );
            })}
          </div>
          <div class="txcols">
            {bank.txs.map((tx, i) => (
              <div key={i} class={`tx t${i + 1}`}>
                <div class="tx-head">
                  <b>{tx.name}: {tx.transfer.from}→{tx.transfer.to} {tx.transfer.amount}</b>
                  <span class={`status ${tx.status}`}>{statusRu(tx.status)}</span>
                </div>
                <ol class="prog">
                  {tx.program.map((op, k) => (
                    <li key={k} class={k < tx.pc ? 'done' : k === tx.pc && !['committed', 'rolledback'].includes(tx.status) ? (tx.status === 'blocked' ? 'cur blocked' : 'cur') : ''}>
                      {opSql(op, tx.transfer)}
                    </li>
                  ))}
                </ol>
                <div style="padding:8px">
                  <button class={`t${i + 1}`} style="width:100%" disabled={!canStep(bank, i) || playing.current !== null} onClick={() => doStep(i)}>
                    Шаг {tx.name}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div class="stack">
          <div class="panel tight">
            <div class="row between"><b class="small">Граф ожиданий (wait-for)</b>{bank.deadlocks > 0 && <span class="tag bad">deadlock × {bank.deadlocks}</span>}</div>
            <WaitFor bank={bank} />
          </div>
          <div class="inv">
            <div class={inv.conservation ? 'ok' : 'bad'}>{inv.conservation ? '✓' : '✗'} Σ = {total}</div>
            <div class={inv.ledger ? 'ok' : 'bad'}>{inv.ledger ? '✓' : '✗'} журнал = баланс</div>
            <div class={inv.nonNegative ? 'ok' : 'bad'}>{inv.nonNegative ? '✓' : '✗'} bal ≥ 0</div>
            <div class={inv.noDeadlock ? 'ok' : 'bad'}>{inv.noDeadlock ? '✓' : '✗'} без deadlock</div>
          </div>
          <div class="log" ref={logRef} aria-live="polite">
            {bank.log.length === 0 && <div class="dim">Жми «Шаг T1» / «Шаг T2» в любом порядке. Ты планировщик базы: попробуй сломать инвариант.</div>}
            {bank.log.map((l, k) => <div key={k} class={`t${l.tx + 1} ${l.kind}`}>{l.kind === 'sql' ? `T${l.tx + 1}> ` : '   '}{l.text}</div>)}
          </div>
          {done && (
            <div class={`callout ${dataOk(inv) ? 'good' : 'bad'} pop`}>
              {dataOk(inv)
                ? <p>Обе транзакции завершены, данные целы. {bank.deadlocks ? 'Но был deadlock: одна транзакция откачена, приложению пришлось бы повторять.' : ''} Это одно чередование. Проверь все.</p>
                : <p><b>Инвариант нарушен.</b> {!inv.ledger ? 'Журнал записал два списания, а баланс уменьшился один раз: обновление потеряно (lost update).' : ''} {!inv.nonNegative ? 'Баланс ушёл в минус: двойное списание.' : ''}</p>}
            </div>
          )}
          <div class="sim-controls">
            <button onClick={() => reset()}>↺ Сброс</button>
            <button onClick={() => { const r = exploreAll(INIT, SCN[scn].transfers, strategy); const s = r.badSchedule ?? r.deadlockSchedule; if (s) playSchedule(s); else playSchedule([0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1]); }}>
              😈 Злой планировщик
            </button>
            <button class="primary" onClick={runExplore}>Проверить все чередования</button>
          </div>
          {explore && (
            <div class={`callout ${explore.violations === 0 && explore.deadlocks === 0 ? 'good' : explore.violations === 0 ? '' : 'bad'} pop`}>
              <p class="mono small">
                чередований: {explore.schedules} · нарушений данных: {explore.violations} · deadlock: {explore.deadlocks}
              </p>
              <p class="small">
                {explore.violations > 0
                  ? 'Есть чередования, где деньги расходятся с журналом. «Злой планировщик» проиграет одно из них.'
                  : explore.deadlocks > 0
                    ? 'Данные целы (жертву deadlock откатывает база), но дедлоки есть: в проде это ошибки 1213 и ретраи под нагрузкой.'
                    : 'Ни одного нарушения и ни одного deadlock на всех чередованиях этой модели.'}
              </p>
            </div>
          )}
        </div>
      </div>

      <Theory title="Что здесь происходит и как это в коде">
        <p>Это модель InnoDB: строка имеет закоммиченное значение и не больше одной незакоммиченной записи. UPDATE и SELECT ... FOR UPDATE берут эксклюзивную блокировку строки до COMMIT. Обычный SELECT читает последнее закоммиченное значение и ничего не блокирует. UPDATE проверяет WHERE на самой свежей версии строки, поэтому условный UPDATE видит чужое списание после его коммита.</p>
        <p><b>Lost update</b> появляется, когда приложение читает баланс, проверяет его в коде и записывает вычисленное значение: оба обработчика прочитали 100, оба записали 20. <b>Deadlock</b>: T1 держит A и ждёт B, T2 держит B и ждёт A. База находит цикл в графе ожиданий и откатывает одну транзакцию (ошибка 1213).</p>
        <p>Решение в проектах: одна операция = одна транзакция; сначала <code>SELECT id ... WHERE id IN (..) ORDER BY id FOR UPDATE</code>, затем условный <code>UPDATE ... AND bal &gt;= ?</code> с проверкой <code>affectedRows</code>, и строка журнала в той же транзакции.</p>
        <p class="row"><GhLink repo="ragemp-rp-server" path="src/server/modules/character/money.ts" /> <GhLink repo="fivem-rp-economy" path="src/server/economy/economy.repository.ts" /> <GhLink repo="ragemp-rp-server" path="src/server/modules/bank/bank.repository.ts" /></p>
      </Theory>
      <RealData>
        <p class="small">Интеграционные тесты на MariaDB 11.4: баланс 500, 20 параллельных переводов по 100 через <code>Promise.all</code>, проходит ровно 5, сумма по журналу равна балансам. Второй тест шлёт 20 встречных переводов и ждёт отсутствия deadlock и неизменной суммы 10 000 (fivem-rp-economy). В ragemp-rp-server десять одновременных выдач одного предмета дают ровно один успех.</p>
        <p class="small" style="margin:0">Честная оговорка из статьи: такие тесты доказывают отсутствие сбоев на проверенных чередованиях, а не отсутствие гонок. Модель-чекер здесь перебирает все чередования, но маленькой модели.</p>
      </RealData>
    </div>
  );
}

function statusRu(s: string) {
  return ({ idle: 'ожидает', running: 'идёт', blocked: 'ждёт lock', committed: 'COMMIT', rolledback: 'ROLLBACK' } as Record<string, string>)[s] ?? s;
}

function WaitFor({ bank }: { bank: BankState }) {
  const edges = bank.txs.flatMap((tx, i) => {
    if (tx.status !== 'blocked' || !tx.waitingFor) return [];
    const holder = bank.rows[tx.waitingFor].lock;
    return holder === null || holder === i ? [] : [{ from: i, to: holder, acc: tx.waitingFor }];
  });
  const cycle = bank.lastCycle;
  const showCycle = !!cycle && bank.deadlocks > 0;
  const pos = [{ x: 60, y: 55 }, { x: 220, y: 55 }];
  return (
    <svg viewBox="0 0 280 110" width="100%" role="img" aria-label={showCycle ? 'Цикл в графе ожиданий: deadlock' : `Рёбер ожидания: ${edges.length}`}>
      <defs>
        <marker id="arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#ffb627" /></marker>
        <marker id="arrRed" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#ff6b8b" /></marker>
      </defs>
      {showCycle && (
        <>
          <path d="M90,40 C130,8 150,8 190,40" fill="none" stroke="#ff6b8b" stroke-width="2.5" marker-end="url(#arrRed)" />
          <path d="M190,70 C150,102 130,102 90,70" fill="none" stroke="#ff6b8b" stroke-width="2.5" marker-end="url(#arrRed)" />
          <text x="140" y="60" text-anchor="middle" fill="#ff6b8b" font-size="11">цикл → 1213</text>
        </>
      )}
      {!showCycle && edges.map((e, k) => {
        const a = pos[e.from], b = pos[e.to];
        const dir = b.x > a.x ? 1 : -1;
        const y = e.from === 0 ? 40 : 70;
        return (
          <g key={k}>
            <path d={`M${a.x + 30 * dir},${y} L${b.x - 30 * dir},${y}`} stroke="#ffb627" stroke-width="2" marker-end="url(#arr)" />
            <text x="140" y={y - 6} text-anchor="middle" fill="#ffb627" font-size="10">ждёт id={ACC_ROW_ID[e.acc]}</text>
          </g>
        );
      })}
      {bank.txs.map((tx, i) => (
        <g key={i}>
          <circle cx={pos[i].x} cy={pos[i].y} r="26" fill="#14171a" stroke={i === 0 ? '#5aa9e6' : '#ffb627'} stroke-width="2" opacity={tx.status === 'rolledback' ? 0.35 : 1} />
          <text x={pos[i].x} y={pos[i].y + 5} text-anchor="middle" fill="#ece6da" font-size="15" font-weight="700">{tx.name}</text>
        </g>
      ))}
      {edges.length === 0 && !showCycle && <text x="140" y="100" text-anchor="middle" fill="#6c757d" font-size="10">никто никого не ждёт</text>}
    </svg>
  );
}

// ---- isolation sandbox -----------------------------------------------------------------------------

function IsolationSandbox() {
  const [scId, setScId] = useState<AnomalyId>('nonrepeatable');
  const [level, setLevel] = useState<Level>('RC');
  const [engine, setEngine] = useState<DbEngine>('innodb');
  const [atomic, setAtomic] = useState(false);
  const sc = SCENARIOS.find((s) => s.id === scId)!;
  const [hist, setHist] = useState<number[]>([]);
  const iso = useMemo<IsoState>(() => {
    const s = createIso(level, engine, sc.rows, sc.scripts(atomic));
    for (const h of hist) isoStep(s, h);
    return s;
  }, [scId, level, engine, atomic, hist]);
  const [guess, setGuess] = useState<string | null>(null);
  const [revealed, setRevealed] = useState(false);
  const [solved, setSolved] = useState<Set<string>>(new Set());
  const timer = useRef<number | null>(null);
  useEffect(() => () => { if (timer.current) clearInterval(timer.current); }, []);

  const fresh = () => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
    setHist([]);
    setGuess(null);
    setRevealed(false);
  };

  const options = useMemo(() => {
    const set = new Set<string>();
    for (const lv of ['RC', 'RR'] as Level[]) for (const en of ['innodb', 'postgres'] as DbEngine[]) set.add(sc.observe(runScenario(sc, lv, en, atomic)));
    if (sc.id === 'lostUpdate') set.add('130');
    return [...set].sort();
  }, [scId, atomic]);

  const expected = sc.observe(runScenario(sc, level, engine, atomic));

  const stepTx = (i: number) => {
    setHist((h) => [...h, i]);
    play('click');
  };

  const runCanonical = () => {
    fresh();
    let k = 0;
    const sched = sc.schedule;
    timer.current = window.setInterval(() => {
      if (k >= sched.length) {
        clearInterval(timer.current!);
        timer.current = null;
        setRevealed(true);
        return;
      }
      const i = sched[k++];
      setHist((h) => [...h, i]);
    }, 450);
  };

  const submitGuess = (g: string) => {
    if (guess) return;
    runCanonical();
    setGuess(g);
    const ok = g === expected;
    if (ok) {
      play('good');
      const key = `${scId}:${level}:${engine}:${atomic}`;
      if (!solved.has(key)) {
        awardXp(10, 'Верный прогноз');
        const next = new Set(solved).add(key);
        setSolved(next);
        const distinct = new Set([...next].map((k) => k.split(':')[0]));
        bump('iso-correct');
        if (distinct.size >= 3) win('bank', 'isolation');
      }
    } else play('bad');
  };

  const anomaly = revealed && sc.anomaly(iso);
  return (
    <div class="stack">
      <div class="panel stack">
        <Seg label="Аномалия" value={scId} onChange={(v) => { setScId(v); fresh(); }} options={SCENARIOS.map((s) => ({ id: s.id, label: s.title }))} />
        <div class="row">
          <Seg label="Уровень изоляции" value={level} onChange={(v) => { setLevel(v); fresh(); }} options={[{ id: 'RC', label: 'READ COMMITTED' }, { id: 'RR', label: 'REPEATABLE READ' }]} />
          <Seg label="СУБД" value={engine} onChange={(v) => { setEngine(v); fresh(); }} options={[{ id: 'innodb', label: 'MariaDB/InnoDB' }, { id: 'postgres', label: 'PostgreSQL' }]} />
        </div>
        {scId === 'lostUpdate' && (
          <label class="toggle"><input type="checkbox" checked={atomic} onChange={(e) => { const v = (e.target as HTMLInputElement).checked; setAtomic(v); fresh(); }} /><span><b>Атомарный UPDATE</b> <code>SET bal = bal + ?</code> вместо значения, посчитанного в коде</span></label>
        )}
        <p class="small muted" style="margin:0">{sc.story}</p>
      </div>

      <div class="panel stack">
        <b>Прогноз: {sc.question}</b>
        <div class="choice-list">
          {options.map((o) => (
            <button key={o} class={`choice ${guess && o === expected ? 'correct' : ''} ${guess === o && o !== expected ? 'wrong shake' : ''}`} disabled={!!guess} onClick={() => submitGuess(o)}>{o}</button>
          ))}
        </div>
        <p class="tiny dim" style="margin:0">Выбери ответ, и сценарий проиграется в каноническом порядке. Или шагай вручную ниже.</p>
      </div>

      <div class="txcols">
        {iso.txs.map((tx, i) => (
          <div key={i} class={`tx t${i + 1}`}>
            <div class="tx-head">
              <b>{tx.name} · {level}</b>
              <span class={`status ${tx.status === 'committed' ? 'committed' : tx.status === 'aborted' ? 'aborted' : tx.status === 'blocked' ? 'blocked' : ''}`}>{tx.status === 'aborted' ? 'ABORT' : tx.status === 'committed' ? 'COMMIT' : tx.status === 'blocked' ? 'ждёт' : `снимок: ${tx.snapshot ?? '—'}`}</span>
            </div>
            <ol class="prog">
              {tx.script.map((st, k) => <li key={k} class={k < tx.pc ? 'done' : k === tx.pc && tx.status !== 'aborted' ? 'cur' : ''}>{stmtSql(st)}</li>)}
            </ol>
            <div class="small mono" style="padding:0 10px 6px;color:var(--muted)">{Object.entries(tx.locals).map(([k, v]) => `${k}=${v}`).join('  ')}</div>
            <div style="padding:8px"><button class={`t${i + 1}`} style="width:100%" disabled={!isoCanStep(iso, i)} onClick={() => stepTx(i)}>Шаг {tx.name}</button></div>
          </div>
        ))}
      </div>
      <div class="log">
        {iso.log.length === 0 && <div class="dim">Пусто. Шагай транзакции или сделай прогноз.</div>}
        {iso.log.map((l, k) => <div key={k} class={`t${l.tx + 1} ${l.kind}`}>{l.kind === 'sql' ? `T${l.tx + 1}> ` : '   '}{l.text}</div>)}
      </div>
      {revealed && (
        <div class={`callout ${anomaly ? 'bad' : 'good'} pop`}>
          <p><b>{anomaly ? `Аномалия: ${sc.title.toLowerCase()}` : 'Аномалии нет'}</b> · ответ: {expected}</p>
          <p class="small">{sc.explain}</p>
        </div>
      )}
      <Theory title="Шпаргалка: уровни изоляции">
        <table class="data">
          <thead><tr><th>Аномалия</th><th>READ COMMITTED</th><th>REPEATABLE READ (InnoDB)</th><th>REPEATABLE READ (PostgreSQL)</th></tr></thead>
          <tbody>
            <tr><td>Грязное чтение</td><td>нет</td><td>нет</td><td>нет</td></tr>
            <tr><td>Неповторяемое чтение</td><td>есть</td><td>нет (снимок)</td><td>нет (снимок)</td></tr>
            <tr><td>Фантом (обычный SELECT)</td><td>есть</td><td>нет (снимок)</td><td>нет (снимок)</td></tr>
            <tr><td>Lost update (read-modify-write)</td><td>есть</td><td>есть</td><td>ошибка 40001, нужен повтор</td></tr>
          </tbody>
        </table>
        <p class="small" style="margin-top:8px">InnoDB по умолчанию работает в REPEATABLE READ, oxmysql (FiveM) использует READ COMMITTED. Модель описывает классическое поведение MySQL и MariaDB 11.4 (версия в CI проектов); в новых MariaDB есть параметр <code>innodb_snapshot_isolation</code>, с которым запись поверх чужого коммита после снимка тоже даёт ошибку.</p>
      </Theory>
    </div>
  );
}
