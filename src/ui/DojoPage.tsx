import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { CARDS, PROJECTS, type Card, type Project } from '../content/cards';
import { getState, setState, useStore } from '../core/store';
import { dayNumber } from '../core/dates';
import { isDue, newCard, previewIntervals, review, type Grade } from '../engines/sm2';
import { awardXp, checkAchievements } from '../core/game';
import { play } from '../core/sound';
import { href } from '../core/router';
import { gh, Seg, Tabs } from './common';
import { zoneById } from '../content/zones';

const NEW_PER_SESSION = 8;
const ANSWER_SECONDS = 120;

type Mode = 'review' | 'mock' | 'browse';

export function DojoPage() {
  const [mode, setMode] = useState<Mode>('review');
  return (
    <div>
      <div class="page-head">
        <span class="seal" aria-hidden="true">札</span>
        <div class="grow">
          <div class="tiny mono dim">ЗОНА 7</div>
          <h1 style="margin:0">Додзё собеседований</h1>
          <p>Отвечай вслух, потом сверяйся с ключевыми пунктами. Интервальные повторения SM-2 и пробные собеседования.</p>
        </div>
      </div>
      <Tabs tabs={[{ id: 'review', label: 'Повторение' }, { id: 'mock', label: 'Пробное собеседование' }, { id: 'browse', label: 'Все карточки' }]} value={mode} onChange={setMode} />
      {mode === 'review' && <ReviewSession />}
      {mode === 'mock' && <MockInterview />}
      {mode === 'browse' && <Browse />}
    </div>
  );
}

function useTimer(running: boolean, seconds: number) {
  const [left, setLeft] = useState(seconds);
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setLeft((x) => Math.max(0, x - 1)), 1000);
    return () => clearInterval(t);
  }, [running]);
  return [left, setLeft] as const;
}

function TimerRing({ left, total }: { left: number; total: number }) {
  const r = 52;
  const c = 2 * Math.PI * r;
  const frac = left / total;
  const mm = Math.floor(left / 60);
  const ss = String(left % 60).padStart(2, '0');
  return (
    <svg class="ring" viewBox="0 0 120 120" role="timer" aria-label={`Осталось ${mm} мин ${ss} с`}>
      <circle cx="60" cy="60" r={r} fill="none" stroke="#2b3137" stroke-width="8" />
      <circle cx="60" cy="60" r={r} fill="none" stroke={left <= 20 ? '#ff6b8b' : '#ff5a36'} stroke-width="8" stroke-linecap="round"
        stroke-dasharray={c} stroke-dashoffset={c * (1 - frac)} transform="rotate(-90 60 60)" style="transition: stroke-dashoffset 1s linear" />
      <text x="60" y="68" text-anchor="middle" fill="#ece6da" font-size="24" font-weight="700">{mm}:{ss}</text>
    </svg>
  );
}

/** One card: question → answer out loud with timer → reveal → checklist. Calls onDone with the checked fraction. */
function CardRunner({ card, onRevealed, children }: { card: Card; onRevealed?: (checked: boolean[]) => void; children?: (checked: boolean[]) => preact.ComponentChildren }) {
  const [phase, setPhase] = useState<'q' | 'answering' | 'revealed'>('q');
  const [left, setLeft] = useTimer(phase === 'answering', ANSWER_SECONDS);
  const [checked, setChecked] = useState<boolean[]>(card.points.map(() => false));
  useEffect(() => { setPhase('q'); setLeft(ANSWER_SECONDS); setChecked(card.points.map(() => false)); }, [card.id]);
  useEffect(() => { if (phase === 'answering' && left === 0) { play('bad'); } }, [left]);
  const z = card.zone ? zoneById(card.zone) : null;
  return (
    <div class="stack">
      <div class="card-face">
        <div class="row between" style="margin-bottom:8px">
          <span class="tag info">{PROJECTS[card.project]}</span>
          <span class="tag">{card.star ? '⭐ ' : ''}{card.topic}</span>
        </div>
        <div class="card-q">{card.q}</div>
      </div>
      {phase === 'q' && (
        <div class="row">
          <button class="primary grow" onClick={() => { setPhase('answering'); play('click'); }}>Отвечаю вслух · 2:00</button>
          <button onClick={() => setPhase('revealed')}>Сразу ответ</button>
        </div>
      )}
      {phase === 'answering' && (
        <div class="panel stack center">
          <TimerRing left={left} total={ANSWER_SECONDS} />
          <p class="small muted" style="margin:0">{left === 0 ? 'Время. Как на собеседовании: заканчивай мысль.' : 'Говори как на собеседовании: суть, решение, цена, что не сделано.'}</p>
          <button class="primary" onClick={() => { setPhase('revealed'); onRevealed?.(checked); }}>Показать ответ</button>
        </div>
      )}
      {phase === 'revealed' && (
        <div class="stack pop">
          <div class="panel answer">
            <h3>Модельный ответ</h3>
            <p style="margin:0">{card.a}</p>
            {(card.src || z) && (
              <div class="row small" style="margin-top:10px">
                {card.src && <a href={gh(card.src.repo, card.src.path)} target="_blank" rel="noopener noreferrer" class="mono">{card.src.repo}/{card.src.path}</a>}
                {z && <a href={href(`/zone/${z.id}`)}>→ зона «{z.title}»</a>}
              </div>
            )}
          </div>
          <div class="panel">
            <h3>Что ты сказал? Отметь честно</h3>
            <ul class="checklist">
              {card.points.map((p, i) => (
                <li key={i}>
                  <label>
                    <input type="checkbox" checked={checked[i]} onChange={(e) => { const n = [...checked]; n[i] = (e.target as HTMLInputElement).checked; setChecked(n); }} />
                    <span>{p}</span>
                  </label>
                </li>
              ))}
            </ul>
          </div>
          {children?.(checked)}
        </div>
      )}
    </div>
  );
}

function ReviewSession() {
  const s = useStore();
  const [project, setProject] = useState<Project | 'all'>('all');
  const [session, setSession] = useState(0);
  const today = dayNumber();
  const queue = useMemo(() => {
    const pool = CARDS.filter((c) => project === 'all' || c.project === project);
    const due = pool.filter((c) => s.cards[c.id] && isDue(s.cards[c.id], today)).sort((a, b) => s.cards[a.id].due - s.cards[b.id].due);
    const fresh = pool.filter((c) => !s.cards[c.id]).sort((a, b) => Number(!!b.star) - Number(!!a.star)).slice(0, NEW_PER_SESSION);
    return [...due, ...fresh];
    // Recompute only when the filter changes or a new session starts, not after every grade.
  }, [project, session]);
  const [idx, setIdx] = useState(0);
  const [done, setDone] = useState(0);
  useEffect(() => { setIdx(0); setDone(0); }, [project]);

  const card = queue[idx];
  const known = Object.keys(s.cards).length;
  const dueTotal = CARDS.filter((c) => s.cards[c.id] && isDue(s.cards[c.id], today)).length;

  const grade = (g: Grade, checked: boolean[]) => {
    const prev = getState().cards[card.id] ?? newCard(today);
    const next = review(prev, g, today);
    setState((d) => {
      d.cards[card.id] = next;
      d.reviews += 1;
    });
    const frac = checked.filter(Boolean).length / Math.max(1, checked.length);
    awardXp(g === 'again' ? 3 : 5 + Math.round(frac * 5), undefined);
    play(g === 'again' ? 'bad' : 'good');
    checkAchievements();
    setDone(done + 1);
    setIdx(idx + 1);
  };

  return (
    <div class="stack">
      <div class="kpis">
        <div class="kpi"><div class="v">{dueTotal}</div><div class="l">к повторению сегодня</div></div>
        <div class="kpi"><div class="v">{known}/{CARDS.length}</div><div class="l">карточек начато</div></div>
        <div class="kpi"><div class="v">{s.reviews}</div><div class="l">повторений всего</div></div>
        <div class="kpi"><div class="v">{done}</div><div class="l">в этой сессии</div></div>
      </div>
      <select aria-label="Проект" value={project} onChange={(e) => setProject((e.target as HTMLSelectElement).value as Project | 'all')}>
        <option value="all">Все проекты</option>
        {(Object.keys(PROJECTS) as Project[]).map((p) => <option key={p} value={p}>{PROJECTS[p]}</option>)}
      </select>
      {card ? (
        <>
          <div class="tiny dim mono">карточка {idx + 1} из {queue.length} · {s.cards[card.id] ? 'повторение' : 'новая'}</div>
          <CardRunner card={card}>
            {(checked) => {
              const prev = s.cards[card.id] ?? newCard(today);
              const pv = previewIntervals(prev, today);
              const fmt = (d: number) => (d < 30 ? `${d} дн` : `${Math.round(d / 30)} мес`);
              return (
                <div class="grades" role="group" aria-label="Оценка ответа">
                  <button class="again" onClick={() => grade('again', checked)}>Снова<small>{fmt(pv.again)}</small></button>
                  <button class="hard" onClick={() => grade('hard', checked)}>Трудно<small>{fmt(pv.hard)}</small></button>
                  <button class="good" onClick={() => grade('good', checked)}>Хорошо<small>{fmt(pv.good)}</small></button>
                  <button class="easy" onClick={() => grade('easy', checked)}>Легко<small>{fmt(pv.easy)}</small></button>
                </div>
              );
            }}
          </CardRunner>
        </>
      ) : (
        <div class="panel center stack pop" style="padding:30px 16px">
          <div style="font-size:2.5rem">終</div>
          <h2>На сегодня всё</h2>
          <p class="muted">{done ? `Повторено ${done}. ` : ''}Следующие карточки появятся по расписанию SM-2. Можно пройти пробное собеседование.</p>
          <button onClick={() => { setSession(session + 1); setIdx(0); setDone(0); }}>Проверить, не появилось ли новых</button>
        </div>
      )}
      <details class="theory">
        <summary>Как работает SM-2</summary>
        <div>
          <p>У карточки есть фактор лёгкости EF (старт 2.5) и интервал. Удачный ответ: интервал 1 день, потом 6, потом предыдущий × EF. Оценка меняет EF: EF' = EF + 0.1 − (5 − q)(0.08 + (5 − q)·0.02), не ниже 1.3. «Снова» сбрасывает серию: карточка вернётся завтра. Кнопки соответствуют q = 1, 3, 4, 5.</p>
        </div>
      </details>
    </div>
  );
}

function MockInterview() {
  const [project, setProject] = useState<Project | 'all'>('all');
  const [count, setCount] = useState(5);
  const [cards, setCards] = useState<Card[] | null>(null);
  const [idx, setIdx] = useState(0);
  const [scores, setScores] = useState<{ card: Card; frac: number }[]>([]);
  const s = useStore();
  const last = s.mocks[s.mocks.length - 1];

  const start = () => {
    const pool = CARDS.filter((c) => project === 'all' || c.project === project);
    // At least half of the questions are starred ones: those are asked almost everywhere.
    const starred = shuffle(pool.filter((c) => c.star));
    const rest = shuffle(pool.filter((c) => !c.star));
    const n = Math.min(count, pool.length);
    const picked = [...starred.slice(0, Math.ceil(n / 2))];
    for (const c of shuffle([...starred.slice(picked.length), ...rest])) if (picked.length < n) picked.push(c);
    setCards(shuffle(picked));
    setIdx(0);
    setScores([]);
    play('click');
  };

  const finish = (all: { card: Card; frac: number }[]) => {
    const score = all.reduce((n, x) => n + x.frac, 0) / all.length;
    const weak = [...new Set(all.filter((x) => x.frac < 0.6).map((x) => x.card.topic))];
    setState((d) => {
      d.mocks = [...d.mocks, { at: Date.now(), score, weak }].slice(-50);
    });
    awardXp(20 + Math.round(score * 40), 'Пробное собеседование');
    checkAchievements();
  };

  if (cards && idx >= cards.length) {
    const score = scores.reduce((n, x) => n + x.frac, 0) / scores.length;
    const weak = scores.filter((x) => x.frac < 0.6);
    return (
      <div class="stack pop">
        <div class="panel stack center">
          <div class="tiny mono dim">ИТОГ</div>
          <div class="timer" style={`color:${score >= 0.8 ? 'var(--jade)' : score >= 0.5 ? 'var(--amber)' : 'var(--rose)'}`}>{Math.round(score * 100)}%</div>
          <p class="muted" style="margin:0">{score >= 0.8 ? 'Уверенно. Такой ответ запомнят.' : score >= 0.5 ? 'Неплохо, но в пунктах есть дыры.' : 'Рано на собеседование по этим темам: повтори слабые.'}</p>
        </div>
        <div class="panel">
          <h3>Слабые темы</h3>
          {weak.length === 0 ? <p class="muted">Нет: все ответы закрыли больше 60% ключевых пунктов.</p> : (
            <ul class="stack" style="padding-left:18px;margin:0">
              {weak.map((w) => (
                <li key={w.card.id}>
                  <b>{w.card.topic}</b> <span class="muted small">({PROJECTS[w.card.project]}, {Math.round(w.frac * 100)}%)</span>
                  <div class="small">{w.card.q}</div>
                  <div class="row small">
                    {w.card.zone && <a href={href(`/zone/${w.card.zone}`)}>→ тренировать в зоне</a>}
                    {w.card.src && <a href={gh(w.card.src.repo, w.card.src.path)} target="_blank" rel="noopener noreferrer">→ {w.card.src.path.split('/').pop()}</a>}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
        <button class="primary" onClick={() => setCards(null)}>Новое собеседование</button>
      </div>
    );
  }

  if (cards) {
    const card = cards[idx];
    return (
      <div class="stack">
        <div class="row between"><span class="tag warn">вопрос {idx + 1} из {cards.length}</span><button class="small ghost" onClick={() => setCards(null)}>Прервать</button></div>
        <CardRunner card={card}>
          {(checked) => (
            <button class="primary" onClick={() => {
              const frac = checked.filter(Boolean).length / checked.length;
              const all = [...scores, { card, frac }];
              setScores(all);
              if (idx + 1 >= cards.length) finish(all);
              setIdx(idx + 1);
              play('click');
            }}>
              {idx + 1 >= cards.length ? 'Завершить' : 'Следующий вопрос'}
            </button>
          )}
        </CardRunner>
      </div>
    );
  }

  return (
    <div class="stack">
      <div class="panel stack">
        <h3>Пробное собеседование</h3>
        <p class="small muted">Случайные вопросы по проекту, на каждый 2 минуты вслух. После ответа отмечаешь, какие ключевые пункты прозвучали. В конце список слабых тем со ссылками на зоны и файлы.</p>
        <select aria-label="Проект" value={project} onChange={(e) => setProject((e.target as HTMLSelectElement).value as Project | 'all')}>
          <option value="all">Все проекты вперемешку</option>
          {(Object.keys(PROJECTS) as Project[]).map((p) => <option key={p} value={p}>{PROJECTS[p]}</option>)}
        </select>
        <Seg label="Число вопросов" value={count} onChange={setCount} options={[{ id: 3, label: '3' }, { id: 5, label: '5' }, { id: 8, label: '8' }]} />
        <button class="primary" onClick={start}>Начать</button>
      </div>
      {last && (
        <div class="panel small">
          Последнее: <b>{Math.round(last.score * 100)}%</b> · {new Date(last.at).toLocaleDateString('ru-RU')}
          {last.weak.length > 0 && <> · слабые: {last.weak.join(', ')}</>}
        </div>
      )}
    </div>
  );
}

function Browse() {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const s = useStore();
  const input = useRef<HTMLInputElement>(null);
  const list = CARDS.filter((c) => !q || (c.q + c.topic + c.a).toLowerCase().includes(q.toLowerCase()));
  return (
    <div class="stack">
      <input ref={input} type="text" placeholder="Поиск по вопросам и ответам" value={q} onInput={(e) => setQ((e.target as HTMLInputElement).value)} aria-label="Поиск" />
      {(Object.keys(PROJECTS) as Project[]).map((p) => {
        const items = list.filter((c) => c.project === p);
        if (!items.length) return null;
        return (
          <div key={p} class="stack">
            <h3 style="margin:8px 0 0">{PROJECTS[p]}</h3>
            {items.map((c) => (
              <div key={c.id} class="panel tight">
                <button class="ghost" style="width:100%;justify-content:space-between;text-align:left;border:none;min-height:auto;padding:4px" aria-expanded={open === c.id} onClick={() => setOpen(open === c.id ? null : c.id)}>
                  <span>{c.star ? '⭐ ' : ''}{c.q}</span>
                  <span class="tag" style="margin-left:8px">{s.cards[c.id] ? `через ${Math.max(0, s.cards[c.id].due - dayNumber())} дн` : 'новая'}</span>
                </button>
                {open === c.id && (
                  <div class="small pop" style="padding:6px 4px 2px">
                    <p>{c.a}</p>
                    <ul style="margin:0;padding-left:18px">{c.points.map((p) => <li key={p}>{p}</li>)}</ul>
                    {c.src && <a href={gh(c.src.repo, c.src.path)} target="_blank" rel="noopener noreferrer" class="mono">{c.src.repo}/{c.src.path}</a>}
                  </div>
                )}
              </div>
            ))}
          </div>
        );
      })}
    </div>
  );
}

function shuffle<T>(xs: T[]): T[] {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
