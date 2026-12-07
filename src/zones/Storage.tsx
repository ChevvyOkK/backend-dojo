import { useRef, useState } from 'preact/hooks';
import { bloomPositions, bloomK, DEFAULT_LSM, Lsm, replayWal, theoreticalFp, WAL_HEADER, type GetStep, type LsmOptions, type SyncPolicy } from '../engines/lsm';
import { BossQuiz, ChallengeList, GhLink, RealData, Seg, Tabs, Theory, ZoneHeader, win } from '../ui/common';
import { unlock } from '../core/game';
import { play } from '../core/sound';

export function StorageZone() {
  const [tab, setTab] = useState<'tower' | 'goals' | 'boss'>('tower');
  return (
    <div>
      <ZoneHeader zone="storage" />
      <Tabs tabs={[{ id: 'tower', label: 'Башня' }, { id: 'goals', label: 'Испытания' }, { id: 'boss', label: 'Босс' }]} value={tab} onChange={setTab} />
      {tab === 'tower' && <Tower />}
      {tab === 'goals' && <ChallengeList zone="storage" />}
      {tab === 'boss' && <BossQuiz zone="storage" />}
    </div>
  );
}

const WORDS = ['gold', 'iron', 'wood', 'fish', 'salt', 'silk', 'wine', 'rice', 'tea', 'jade', 'clay', 'wool'];

function Tower() {
  const [opts, setOpts] = useState<LsmOptions>({ ...DEFAULT_LSM });
  const dbRef = useRef(new Lsm({ ...DEFAULT_LSM }));
  const [, setVer] = useState(0);
  const [key, setKey] = useState('gold');
  const [val, setVal] = useState('100');
  const [trace, setTrace] = useState<{ key: string; value: string | null; steps: GetStep[] } | null>(null);
  const [msg, setMsg] = useState<{ kind: string; text: string } | null>(null);
  const [recovery, setRecovery] = useState<ReturnType<Lsm['recover']> | null>(null);
  const [fp, setFp] = useState<ReturnType<Lsm['falsePositiveRate']> | null>(null);
  const db = dbRef.current;
  const bump = () => setVer((v) => v + 1);

  const afterWrite = (evBefore: number) => {
    const evs = db.events.slice(evBefore);
    if (evs.some((e) => e.kind === 'flush')) { win('storage', 'flush'); play('good'); }
    const comp = evs.filter((e) => e.kind === 'compact');
    if (comp.length) {
      win('storage', 'compact');
      const c = comp[comp.length - 1];
      if (c.kind === 'compact') setMsg({ kind: 'good', text: `Компактация: таблицы ${c.from.map((x) => '#' + x).join(', ')} → #${c.to} (tier ${c.tier})${c.droppedTombstones ? `, выброшено tombstone: ${c.droppedTombstones} (это нижний уровень)` : ''}.` });
    } else if (evs.some((e) => e.kind === 'flush')) setMsg({ kind: 'good', text: 'memtable заполнена → flush в SSTable tier 0: tmp, fsync, rename, новый MANIFEST, свежий WAL.' });
    bump();
  };
  const doPut = (k = key, v: string | null = val) => {
    const before = db.events.length;
    try { db.put(k, v); setMsg(null); play('click'); } catch (e) { setMsg({ kind: 'bad', text: (e as Error).message }); play('bad'); }
    setTrace(null);
    afterWrite(before);
  };
  const doGet = () => {
    if (db.crashed) { setMsg({ kind: 'bad', text: 'база упала: сначала восстановление' }); return; }
    const r = db.get(key);
    setTrace({ key, value: r.value, steps: r.trace });
    if (r.trace.some((s) => s.result === 'false-positive')) { win('storage', 'bloom'); unlock('false-positive'); play('good'); }
    bump();
  };
  const random5 = () => {
    for (let i = 0; i < 5; i++) {
      const before = db.events.length;
      try { db.put(WORDS[Math.floor(Math.random() * WORDS.length)], String(Math.floor(Math.random() * 999))); } catch { /* crashed */ }
      afterWrite(before);
    }
  };
  const reset = (o = opts) => { dbRef.current = new Lsm({ ...o }); setTrace(null); setMsg(null); setRecovery(null); setFp(null); bump(); };
  const setOpt = (o: Partial<LsmOptions>) => { const n = { ...opts, ...o }; setOpts(n); reset(n); };
  const crash = (kind: 'process' | 'power') => {
    if (db.crashed) return;
    const r = db.crash(kind, 'inflight');
    setRecovery(null);
    setMsg({ kind: 'bad', text: kind === 'process' ? `kill -9 посреди записи: в логе ${r.tornBytes} байт недописанной записи, memtable в памяти потеряна. Page cache ОС жив.` : `Питание отключено посреди записи: на диске осталось только то, что было fsync-нуто (потеряно ${r.lostBytes} байт), memtable потеряна.` });
    play('bad');
    bump();
  };
  const recover = () => {
    const r = db.recover();
    setRecovery(r);
    if (r.missingAcked.length === 0) { win('storage', 'crash'); unlock('survivor'); play('star'); } else play('bad');
    setMsg(null);
    bump();
  };

  const wal = db.wal;
  const parsed = replayWal(wal);
  const tiers = [...new Set(db.tables.map((t) => t.tier))].sort((a, b) => b - a);
  const probeTable = trace ? db.tables.find((t) => trace.steps.some((s) => s.where.startsWith(`SST #${t.id} `))) : null;

  return (
    <div class="stack">
      <div class="panel stack">
        <div class="row">
          <input type="text" aria-label="Ключ" style="width:110px" value={key} onInput={(e) => setKey((e.target as HTMLInputElement).value)} />
          <input type="text" aria-label="Значение" style="width:90px" value={val} onInput={(e) => setVal((e.target as HTMLInputElement).value)} />
          <button class="primary" onClick={() => doPut()}>put</button>
          <button onClick={doGet}>get</button>
          <button onClick={() => doPut(key, null)}>delete</button>
          <button onClick={random5}>+5 случайных</button>
          <button class="ghost" onClick={() => reset()}>↺</button>
        </div>
        <div class="row small">
          <span>fsync:</span>
          <Seg<SyncPolicy> label="SyncPolicy" value={opts.sync} onChange={(sync) => setOpt({ sync })} options={[{ id: 'always', label: 'Always' }, { id: 'interval', label: 'Interval (каждые 3)' }, { id: 'never', label: 'Never' }]} />
        </div>
        <div class="row small">
          <label>memtable: <b>{opts.memtableLimit}</b> записей <input type="range" min="2" max="6" value={opts.memtableLimit} onChange={(e) => setOpt({ memtableLimit: +(e.target as HTMLInputElement).value })} style="width:90px" /></label>
          <label>компактация при <b>{opts.compactionTrigger}</b> таблицах <input type="range" min="2" max="4" value={opts.compactionTrigger} onChange={(e) => setOpt({ compactionTrigger: +(e.target as HTMLInputElement).value })} style="width:70px" /></label>
          <label>Bloom: <b>{opts.bitsPerKey}</b> бит/ключ (k={bloomK(opts.bitsPerKey)}) <input type="range" min="1" max="10" value={opts.bitsPerKey} onChange={(e) => setOpt({ bitsPerKey: +(e.target as HTMLInputElement).value })} style="width:80px" /></label>
        </div>
        <span class="tiny dim">В StrataDB по умолчанию: memtable 4 МБ, компактация при 4 смежных таблицах, 10 бит на ключ, SyncPolicy::Always. Здесь всё крошечное, чтобы видеть механику.</span>
      </div>
      {msg && <div class={`callout ${msg.kind} pop small`}>{msg.text}</div>}

      <div class="grid side">
        <div class="stack">
          <div class="panel tight">
            <div class="row between"><b class="small mono">memtable (std::map)</b><span class="tag">{db.memtable.size}/{opts.memtableLimit}</span></div>
            <div class="row mono small" style="gap:4px;margin-top:6px">
              {db.crashed && <span class="tag bad">потеряна вместе с процессом</span>}
              {!db.crashed && db.memtable.size === 0 && <span class="dim tiny">пусто</span>}
              {[...db.memtable.entries()].sort().map(([k, v]) => <span key={k} class={`tag ${v === null ? 'bad' : 'info'} pop`}>{k}{v === null ? ' ✝' : `=${v}`}</span>)}
            </div>
          </div>
          <div class="panel tight">
            <div class="row between"><b class="small mono">WAL {String(db.logNumber).padStart(6, '0')}.log</b><span class="tag">{wal.length} байт · fsync до {db.syncedLen}</span></div>
            <div style="display:flex;flex-wrap:wrap;gap:2px;margin-top:6px" aria-label="Записи журнала">
              {parsed.records.map((r, i) => (
                <span key={i} class="tag mono" title={`offset ${r.offset}, ${r.size} байт`} style={`border-color:${r.offset + r.size <= db.syncedLen ? 'var(--jade)' : 'var(--amber)'};color:${r.offset + r.size <= db.syncedLen ? 'var(--jade)' : 'var(--amber)'}`}>
                  @{r.offset}·{r.size}B
                </span>
              ))}
              {parsed.stoppedAt !== null && <span class="tag bad mono">@{parsed.stoppedAt}: {wal.length - parsed.stoppedAt}B мусора</span>}
              {wal.length === 0 && <span class="dim tiny">пустой лог</span>}
            </div>
            <p class="tiny dim" style="margin:6px 0 0">Запись = crc32c u32 | length u32 | payload ({WAL_HEADER} байт заголовка). Зелёные пережили бы потерю питания, жёлтые лежат только в page cache.</p>
          </div>
          <div class="panel tight stack">
            <b class="small">Сбой</b>
            <div class="row">
              <button onClick={() => crash('process')} disabled={db.crashed}>💀 kill -9 посреди записи</button>
              <button onClick={() => crash('power')} disabled={db.crashed}>⚡ отключить питание</button>
              <button class="primary" onClick={recover} disabled={!db.crashed}>open(): восстановить</button>
            </div>
            {recovery && (
              <div class={`callout ${recovery.missingAcked.length ? 'bad' : 'good'} pop small`}>
                <p>Replay: {recovery.records.length} записей. {recovery.stoppedAt !== null ? `Остановка на смещении ${recovery.stoppedAt}: ${recovery.reason}. Всё дальше отброшено (префиксная семантика).` : 'Хвост целый.'} Лог переписан без рваного хвоста.</p>
                <p style="margin:0">{recovery.missingAcked.length ? `Потеряны подтверждённые записи: ${recovery.missingAcked.map((m) => m.key).join(', ')}. Так ведёт себя ${opts.sync === 'never' ? 'Never' : 'Interval'} при потере питания: это обещано, а не баг.` : 'Все подтверждённые записи на месте; операция «в полёте» (inflight) не подтверждалась и пропала честно.'}</p>
              </div>
            )}
          </div>
        </div>

        <div class="stack">
          <div class="panel tight">
            <div class="row between"><b class="small mono">SSTables</b><span class="tag">MANIFEST: log_number={db.manifest.logNumber}, [{db.manifest.tables.map((t) => '#' + t).join(', ')}]</span></div>
            {tiers.length === 0 && <p class="tiny dim">Пока нет таблиц. Заполни memtable.</p>}
            {tiers.map((tier) => (
              <div key={tier} style="margin-top:8px">
                <div class="tiny mono" style="color:var(--seal)">tier {tier}</div>
                <div class="stack" style="gap:6px">
                  {db.tables.filter((t) => t.tier === tier).map((t) => (
                    <div key={t.id} class="pop" style={`border:1px solid ${probeTable?.id === t.id ? 'var(--amber)' : 'var(--line)'};border-radius:7px;padding:6px 8px`}>
                      <div class="row mono tiny" style="gap:4px"><b>#{t.id}</b>{t.entries.map((e) => <span key={e.key} class={`tag ${e.value === null ? 'bad' : ''}`}>{e.key}{e.value === null ? ' ✝' : `=${e.value}`}</span>)}</div>
                      <BloomStrip bits={t.bloom.bits} hl={trace ? bloomPositions(t.bloom, trace.key) : []} />
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
          {trace && (
            <div class="panel tight pop">
              <b class="small">get("{trace.key}") → {trace.value === null ? 'не найдено' : trace.value}</b>
              <ol class="small" style="margin:6px 0 0;padding-left:18px">
                {trace.steps.map((s, i) => <li key={i} style={`color:${s.result === 'false-positive' ? 'var(--amber)' : s.result === 'skip' ? 'var(--muted)' : s.result === 'hit' ? 'var(--jade)' : s.result === 'tombstone' ? 'var(--rose)' : 'inherit'}`}><span class="mono">{s.where}</span>: {s.detail}</li>)}
              </ol>
            </div>
          )}
          <div class="panel tight stack">
            <div class="row between"><b class="small">Bloom-лаборатория</b><button class="small" disabled={!db.tables.length} onClick={() => { setFp(db.falsePositiveRate()); play('click'); }}>1000 отсутствующих ключей на таблицу</button></div>
            {fp && <p class="small" style="margin:0">Ложных «может быть»: {fp.fps} из {fp.probes} = <b>{(fp.rate * 100).toFixed(2)}%</b>. Теория (1 − e<sup>−k·n/m</sup>)<sup>k</sup> ≈ {(theoreticalFp(opts.bitsPerKey) * 100).toFixed(2)}%. На маленьких таблицах разброс больше.</p>}
            <p class="tiny dim" style="margin:0">Хочешь поймать ложное срабатывание руками? Поставь 2–3 бита на ключ, заполни таблицы и делай get по ключам, которых нет (например, «zzz», «abc»).</p>
          </div>
        </div>
      </div>
      <Theory title="Как это устроено в StrataDB">
        <p><b>put</b>: запись в WAL (fsync по политике) → memtable. Заполненная memtable сбрасывается в SSTable tier 0 через tmp, fsync, rename и новый MANIFEST, который хранит список таблиц и <code>log_number</code>: логи ниже него уже целиком в таблицах (так закрыт баг «залежавшегося WAL» из M3). Когда N смежных таблиц одного tier, они сливаются в таблицу следующего tier; новая версия ключа побеждает, tombstone выбрасываются только на нижнем уровне, иначе старое значение «воскреснет».</p>
        <p><b>get</b>: memtable, потом таблицы от новых к старым. Bloom-фильтр отвечает «точно нет» или «может быть»; позиции считаются двойным хешированием h + i·delta, k = 0.69 × бит/ключ.</p>
        <p><b>Восстановление</b>: replayWal читает записи по порядку и останавливается на первой обрезанной, слишком длинной или с неверным CRC. Для рваного хвоста это правильно; цена: повреждение в середине отбрасывает и всё после него. CRC покрывает поле длины, поэтому испорченная длина не уведёт читателя в мусор.</p>
        <p class="row" style="margin:0"><GhLink repo="stratadb" path="src/wal.cpp" /> <GhLink repo="stratadb" path="docs/format.md" /> <GhLink repo="stratadb" path="src/bloom.cpp" /> <GhLink repo="stratadb" path="docs/adr/0002-compaction.md" /></p>
      </Theory>
      <RealData>
        <p class="small">Цена durability (CI 47646083466, виртуальный диск): fillsync с fsync на каждую запись 7.9 тыс. оп/с против 628 тыс. у fillseq без fsync, примерно в 60–70 раз. Bloom: readmissing 3.0 M оп/с с фильтром против 42 k без.</p>
        <p class="small" style="margin:0">Проверка восстановления: обрезка лога по каждому байту, переворот каждого байта, 872 точки падения в fault-injection Env, kill -9 харнес на 300 циклов за прогон. Ограничение: kill -9 не моделирует потерю питания, её моделирует Env.</p>
      </RealData>
    </div>
  );
}

function BloomStrip({ bits, hl }: { bits: Uint8Array; hl: number[] }) {
  const set = new Set(hl);
  return (
    <div style="display:flex;flex-wrap:wrap;gap:1px;margin-top:4px" aria-hidden="true">
      {Array.from(bits).map((b, i) => (
        <i key={i} style={`display:block;width:6px;height:8px;border-radius:1px;background:${set.has(i) ? (b ? '#ffb627' : '#ff6b8b') : b ? '#5aa9e6' : '#1f2429'}`} />
      ))}
    </div>
  );
}
