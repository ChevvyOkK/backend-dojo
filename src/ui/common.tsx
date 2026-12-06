import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { useStore } from '../core/store';
import { completeChallenge, passBoss, awardXp } from '../core/game';
import { play } from '../core/sound';
import { zoneById } from '../content/zones';
import { BOSS, type QuizQ } from '../content/quizzes';

export function Stars({ zone, size }: { zone: string; size?: 'sm' }) {
  const s = useStore();
  const def = zoneById(zone);
  const total = def?.challenges.length ?? 0;
  const got = s.stars[zone]?.length ?? 0;
  return (
    <span class="stars" aria-label={`Звёзды: ${got} из ${total}${s.boss[zone] ? ', босс побеждён' : ''}`} style={size === 'sm' ? 'font-size:.85rem' : ''}>
      {Array.from({ length: total }, (_, i) => (
        <span key={i} class={`star ${i < got ? 'on' : ''}`} aria-hidden="true">★</span>
      ))}
      <span class={`crown ${s.boss[zone] ? 'on' : ''}`} aria-hidden="true">印</span>
    </span>
  );
}

export function Theory({ title, children, open }: { title: string; children: ComponentChildren; open?: boolean }) {
  return (
    <details class="theory" open={open}>
      <summary>{title}</summary>
      <div>{children}</div>
    </details>
  );
}

export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: { id: T; label: string }[]; value: T; onChange: (t: T) => void }) {
  return (
    <div class="tabs" role="tablist">
      {tabs.map((t) => (
        <button key={t.id} role="tab" aria-selected={value === t.id} onClick={() => { play('click'); onChange(t.id); }}>
          {t.label}
        </button>
      ))}
    </div>
  );
}

export function Seg<T extends string | number>({ options, value, onChange, label }: { options: { id: T; label: string }[]; value: T; onChange: (v: T) => void; label: string }) {
  return (
    <div class="seg" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={String(o.id)} aria-pressed={value === o.id} onClick={() => { play('click'); onChange(o.id); }}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function ChallengeList({ zone }: { zone: string }) {
  const s = useStore();
  const def = zoneById(zone)!;
  const done = s.stars[zone] ?? [];
  return (
    <div class="challenges">
      {def.challenges.map((c) => (
        <div key={c.id} class={`challenge ${done.includes(c.id) ? 'done' : ''}`}>
          <span class="mark" aria-hidden="true">{done.includes(c.id) ? '★' : '☆'}</span>
          <div>
            <b>{c.title}</b>
            <div class="small muted">{c.hint}</div>
          </div>
        </div>
      ))}
    </div>
  );
}

export const win = (zone: string, id: string) => {
  const def = zoneById(zone)?.challenges.find((c) => c.id === id);
  return completeChallenge(zone, id, 60, def?.title);
};

export function BossQuiz({ zone }: { zone: string }) {
  const questions: QuizQ[] = BOSS[zone] ?? [];
  const s = useStore();
  const [i, setI] = useState(0);
  const [picked, setPicked] = useState<number | null>(null);
  const [score, setScore] = useState(0);
  const [finished, setFinished] = useState(false);
  if (!questions.length) return null;
  const need = Math.ceil(questions.length * 0.8);

  if (finished) {
    const passed = score >= need;
    return (
      <div class="panel stack pop">
        <h3>{passed ? 'Босс повержен' : 'Босс устоял'}</h3>
        <p>Верно {score} из {questions.length}. Нужно {need}.</p>
        {passed ? <p class="callout good">Печать зоны 印 получена. Её видно на карте.</p> : <p class="callout bad">Перечитай пояснения и попробуй снова: вопросы те же, но теперь ты их понимаешь.</p>}
        <button onClick={() => { setI(0); setPicked(null); setScore(0); setFinished(false); }}>Ещё раз</button>
      </div>
    );
  }

  const q = questions[i];
  const choose = (k: number) => {
    if (picked !== null) return;
    setPicked(k);
    if (k === q.correct) { setScore(score + 1); play('good'); } else play('bad');
  };
  const next = () => {
    if (i + 1 >= questions.length) {
      setFinished(true);
      const final = score;
      if (final >= need) passBoss(zone);
      else awardXp(10, 'Бой с боссом');
      return;
    }
    setI(i + 1);
    setPicked(null);
  };
  return (
    <div class="panel stack">
      <div class="row between">
        <h3 style="margin:0">Босс зоны {s.boss[zone] ? <span class="tag good">побеждён</span> : null}</h3>
        <span class="tag">{i + 1} / {questions.length}</span>
      </div>
      <p class="card-q">{q.q}</p>
      <div class="choice-list">
        {q.options.map((o, k) => (
          <button key={k} class={`choice ${picked !== null && k === q.correct ? 'correct' : ''} ${picked === k && k !== q.correct ? 'wrong shake' : ''}`} onClick={() => choose(k)} disabled={picked !== null && picked !== k && k !== q.correct}>
            {o}
          </button>
        ))}
      </div>
      {picked !== null && (
        <div class={`callout ${picked === q.correct ? 'good' : 'bad'} pop`}>
          <p>{q.explain}</p>
        </div>
      )}
      {picked !== null && <button class="primary" onClick={next}>{i + 1 >= questions.length ? 'Итог' : 'Дальше'}</button>}
    </div>
  );
}

export function RealData({ children }: { children: ComponentChildren }) {
  return (
    <div class="callout real">
      <div class="tiny mono" style="color:var(--amber);margin-bottom:4px">ИЗ РЕАЛЬНОГО ПРОЕКТА</div>
      {children}
    </div>
  );
}

export const gh = (repo: string, path: string) => `https://github.com/ChevvyOkK/${repo}/blob/main/${path}`;

export function GhLink({ repo, path, label }: { repo: string; path: string; label?: string }) {
  return (
    <a href={gh(repo, path)} target="_blank" rel="noopener noreferrer" class="mono small">
      {label ?? `${repo}/${path}`}
    </a>
  );
}

export function ZoneHeader({ zone }: { zone: string }) {
  const z = zoneById(zone)!;
  return (
    <div class="page-head">
      <span class="seal" aria-hidden="true">{z.kanji}</span>
      <div class="grow">
        <div class="tiny mono dim">ЗОНА {z.num} · {z.project}</div>
        <h1 style="margin:0">{z.title}</h1>
        <p>{z.tagline}</p>
      </div>
      <Stars zone={zone} />
    </div>
  );
}
