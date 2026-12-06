import { ZONES } from '../content/zones';
import { CARDS } from '../content/cards';
import { ALL_DAYS } from '../content/plan';
import { useStore } from '../core/store';
import { dayNumber } from '../core/dates';
import { isDue } from '../engines/sm2';
import { href } from '../core/router';
import { Stars } from './common';
import { dayIndex, LinkItem } from './PlanPage';

export function MapPage() {
  const s = useStore();
  const today = dayNumber();
  const due = CARDS.filter((c) => s.cards[c.id] && isDue(s.cards[c.id], today)).length;
  const fresh = CARDS.filter((c) => !s.cards[c.id]).length;
  const idx = dayIndex(s.planStart);
  const task = s.planStart ? ALL_DAYS[Math.min(idx, ALL_DAYS.length - 1)] : ALL_DAYS.find((d) => !s.plan[d.id]) ?? ALL_DAYS[0];
  const totalStars = ZONES.reduce((n, z) => n + z.challenges.length, 0);
  const gotStars = ZONES.reduce((n, z) => n + (s.stars[z.id]?.length ?? 0), 0);
  return (
    <div>
      <section class="hero">
        <div class="panel">
          <div class="tiny mono dim">道場 · МЕСТО, ГДЕ ПОСТИГАЮТ ПУТЬ</div>
          <h1>Backend <em>Dojo</em></h1>
          <p class="muted">Ломай и чини то, что сам построил: гонки в банке, потерянные вебхуки, заблокированный event loop, байткод, WAL и неткод. Каждая зона это живая симуляция с испытаниями и боссом. Цифры из реальных прогонов помечены отдельно.</p>
          <div class="row">
            <a class="btn primary" href={href('/zone/bank')}>Начать с банка</a>
            <a class="btn" href={href('/dojo')}>Карточки {due ? `· ${due} к повторению` : ''}</a>
          </div>
        </div>
        <div class="panel stack">
          <div class="row between"><b>Сегодня</b><span class="tag">{gotStars}/{totalStars} ★</span></div>
          {task && (
            <div>
              <div class="small">{s.planStart ? `День ${Math.min(idx + 1, 28)}: ` : 'Первая задача: '}<b>{task.title}</b> <span class="tag">{task.minutes} мин</span> {s.plan[task.id] && <span class="tag good">готово</span>}</div>
              <div class="small muted" style="margin:4px 0">{task.do}</div>
              <div class="row small">{task.links.slice(0, 3).map((l, k) => <LinkItem key={k} l={l} />)}</div>
            </div>
          )}
          <div class="small muted">Карточки: {due} к повторению, {fresh} новых. <a href={href('/plan')}>Весь план</a></div>
        </div>
      </section>
      <h2 class="mono">Карта зон</h2>
      <div class="zones">
        {ZONES.map((z) => (
          <a key={z.id} class="zone-card" href={href(`/zone/${z.id}`)}>
            <span class="kanji" aria-hidden="true">{z.kanji}</span>
            <span class="num">ЗОНА {z.num}</span>
            <h3>{z.title}</h3>
            <p>{z.tagline}</p>
            <span class="tiny dim mono">{z.project}</span>
            <Stars zone={z.id} size="sm" />
          </a>
        ))}
        <a class="zone-card" href={href('/dojo')}>
          <span class="kanji" aria-hidden="true">札</span>
          <span class="num">ЗОНА 7</span>
          <h3>Додзё собеседований</h3>
          <p>{CARDS.length} карточек с модельными ответами, таймер «отвечай вслух», SM-2 и пробные собеседования.</p>
          <span class="tiny dim mono">повторений: {s.reviews} · собеседований: {s.mocks.length}</span>
        </a>
        <a class="zone-card" href={href('/plan')}>
          <span class="kanji" aria-hidden="true">暦</span>
          <span class="num">ЗОНА 8</span>
          <h3>План на 4 недели</h3>
          <p>Транзакции → сообщения → Node и VM → неткод, хранилище и пробные собеседования.</p>
          <span class="tiny dim mono">{Object.keys(s.plan).length}/{ALL_DAYS.length} задач</span>
        </a>
      </div>
    </div>
  );
}
