import { PLAN, ALL_DAYS, type PlanLink } from '../content/plan';
import { setState, useStore } from '../core/store';
import { localDay } from '../core/dates';
import { awardXp, checkAchievements } from '../core/game';
import { play } from '../core/sound';
import { href } from '../core/router';
import { gh } from './common';

export function dayIndex(start: string | null, today = localDay()): number {
  if (!start) return 0;
  const [y1, m1, d1] = start.split('-').map(Number);
  const [y2, m2, d2] = today.split('-').map(Number);
  return Math.round((new Date(y2, m2 - 1, d2).getTime() - new Date(y1, m1 - 1, d1).getTime()) / 86400000);
}

export function LinkItem({ l }: { l: PlanLink }) {
  if (l.zone) return <a href={href(`/zone/${l.zone}`)}>◆ {l.label}</a>;
  if (l.route) return <a href={href(l.route)}>◆ {l.label}</a>;
  if (l.repo && l.path) return <a class="mono" href={gh(l.repo, l.path)} target="_blank" rel="noopener noreferrer">{l.repo}/{l.label}</a>;
  if (l.url) return <a href={l.url} target="_blank" rel="noopener noreferrer">↗ {l.label}</a>;
  return null;
}

export function PlanPage() {
  const s = useStore();
  const idx = dayIndex(s.planStart);
  const doneCount = Object.keys(s.plan).length;
  const toggle = (id: string, on: boolean) => {
    setState((d) => {
      if (on) d.plan[id] = Date.now();
      else delete d.plan[id];
    });
    if (on) {
      play('good');
      awardXp(20, 'Задача плана');
    }
    checkAchievements();
  };
  return (
    <div class="stack">
      <div class="page-head">
        <span class="seal" aria-hidden="true">暦</span>
        <div class="grow">
          <div class="tiny mono dim">ЗОНА 8</div>
          <h1 style="margin:0">План на 4 недели</h1>
          <p>30–60 минут в день между парами. Каждая задача ведёт в зону и в настоящие файлы твоих репозиториев.</p>
        </div>
      </div>
      <div class="panel stack">
        <div class="row between">
          <b>{doneCount} / {ALL_DAYS.length} задач</b>
          {s.planStart ? <span class="tag">старт {new Date(s.planStart).toLocaleDateString('ru-RU')} · день {Math.min(idx + 1, 28)}</span> : null}
        </div>
        <div class="bar"><i style={`width:${(doneCount / ALL_DAYS.length) * 100}%`} /></div>
        {!s.planStart ? (
          <button class="primary" onClick={() => setState((d) => { d.planStart = localDay(); })}>Начать план сегодня</button>
        ) : (
          <button class="small ghost" onClick={() => setState((d) => { d.planStart = localDay(); })}>Перезапустить календарь с сегодня (отметки сохранятся)</button>
        )}
      </div>
      {PLAN.map((w, wi) => {
        const wDone = w.days.filter((d) => s.plan[d.id]).length;
        const current = s.planStart && idx >= wi * 7 && idx < wi * 7 + 7;
        return (
          <details key={w.n} class="week" open={!!current || (!s.planStart && wi === 0)}>
            <summary>
              <span><b class="mono">Неделя {w.n}.</b> {w.title}</span>
              <span class={`tag ${wDone === w.days.length ? 'good' : ''}`}>{wDone}/{w.days.length}</span>
            </summary>
            <div class="small muted" style="padding:0 14px 10px">Цель: {w.goal}</div>
            {w.days.map((d, di) => {
              const isToday = !!s.planStart && idx === wi * 7 + di;
              return (
                <div key={d.id} class={`day ${isToday ? 'today' : ''}`}>
                  <input type="checkbox" id={d.id} checked={!!s.plan[d.id]} onChange={(e) => toggle(d.id, (e.target as HTMLInputElement).checked)} />
                  <div class="grow">
                    <label for={d.id} style="cursor:pointer">
                      <b>День {wi * 7 + di + 1}. {d.title}</b> <span class="tag">{d.minutes} мин</span> {isToday && <span class="tag warn">сегодня</span>}
                    </label>
                    <div class="small" style="margin-top:4px">{d.do}</div>
                    <div class="links">{d.links.map((l, k) => <LinkItem key={k} l={l} />)}</div>
                  </div>
                </div>
              );
            })}
          </details>
        );
      })}
    </div>
  );
}
