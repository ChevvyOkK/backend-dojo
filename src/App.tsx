import { useEffect, useState } from 'preact/hooks';
import type { ComponentType } from 'preact';
import { useRoute, href } from './core/router';
import { useStore } from './core/store';
import { beltFor, onToast, unlock, checkAchievements, type Toast } from './core/game';
import { streak } from './core/dates';
import { MapPage } from './ui/MapPage';
import { ProfilePage } from './ui/ProfilePage';
import { BankZone } from './zones/Bank';
import { HookFlowZone } from './zones/HookFlow';
import { LoopZone } from './zones/Loop';
import { VmZone } from './zones/VmZone';
import { StorageZone } from './zones/Storage';
import { NetcodeZone } from './zones/Netcode';
import { zoneById } from './content/zones';
import { DojoPage } from './ui/DojoPage';
import { PlanPage } from './ui/PlanPage';

const ZONE_VIEWS: Record<string, ComponentType> = {
  bank: BankZone,
  hookflow: HookFlowZone,
  loop: LoopZone,
  vm: VmZone,
  storage: StorageZone,
  netcode: NetcodeZone,
};

export function App() {
  const path = useRoute();
  const s = useStore();
  const { belt, next, progress } = beltFor(s.xp);
  const st = streak(s.activeDays);

  useEffect(() => {
    const h = new Date().getHours();
    if (h >= 0 && h < 5) unlock('night-owl');
    checkAchievements();
  }, []);
  useEffect(() => {
    document.documentElement.classList.toggle('reduced-motion', s.settings.reducedMotion);
  }, [s.settings.reducedMotion]);

  let view;
  let section = 'map';
  const m = path.match(/^\/zone\/([\w-]+)/);
  if (m) {
    const Z = ZONE_VIEWS[m[1]];
    view = Z ? <Z /> : <NotFound text={zoneById(m[1]) ? 'Эта зона ещё строится.' : 'Нет такой зоны.'} />;
  } else if (path.startsWith('/dojo')) {
    section = 'dojo';
    view = <DojoPage />;
  } else if (path.startsWith('/plan')) {
    section = 'plan';
    view = <PlanPage />;
  } else if (path.startsWith('/profile')) {
    section = 'profile';
    view = <ProfilePage />;
  } else view = <MapPage />;

  useEffect(() => {
    const title = m ? zoneById(m[1])?.title : { dojo: 'Додзё собеседований', plan: 'План на 4 недели', profile: 'Профиль' }[section];
    document.title = title ? `${title} · Backend Dojo` : 'Backend Dojo';
  }, [path]);

  return (
    <>
      <a class="skip" href="#main" onClick={(e) => { e.preventDefault(); document.getElementById('main')?.focus(); }}>К содержимому</a>
      <div class="app">
        <header class="topbar">
          <a class="brand" href={href('/')} aria-label="Backend Dojo, на карту">
            <span class="seal" aria-hidden="true">道</span>
            <span class="brand-name">Backend Dojo</span>
          </a>
          <div class="xpbox" title={`${s.xp} XP`}>
            <div class="xpline">
              <span class="row" style="gap:6px;flex-wrap:nowrap"><i class="belt-chip" style={`background:${belt.color}`} aria-hidden="true" />{belt.name}</span>
              <span>{s.xp}{next ? ` / ${next.min}` : ''} XP</span>
            </div>
            <div class="bar" role="progressbar" aria-label="Прогресс до следующего пояса" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)}><i style={`width:${Math.round(progress * 100)}%`} /></div>
          </div>
          <span class="streak" title="Серия дней подряд" aria-label={`Серия: ${st} дней`}>火 {st}</span>
        </header>
        <nav class="nav" aria-label="Разделы">
          <a href={href('/')} aria-current={section === 'map' ? 'page' : undefined}><span class="ico" aria-hidden="true">地</span>Карта</a>
          <a href={href('/dojo')} aria-current={section === 'dojo' ? 'page' : undefined}><span class="ico" aria-hidden="true">札</span>Додзё</a>
          <a href={href('/plan')} aria-current={section === 'plan' ? 'page' : undefined}><span class="ico" aria-hidden="true">暦</span>План</a>
          <a href={href('/profile')} aria-current={section === 'profile' ? 'page' : undefined}><span class="ico" aria-hidden="true">人</span>Профиль</a>
        </nav>
        <main id="main" tabIndex={-1} style="outline:none">{view}</main>
        <footer class="foot">Backend Dojo · учебная игра по инженерии моих проектов · прогресс хранится только в этом браузере</footer>
      </div>
      <Toasts />
    </>
  );
}

function NotFound({ text }: { text: string }) {
  return (
    <div class="panel center stack" style="padding:40px 16px">
      <h2>{text}</h2>
      <a class="btn" href={href('/')}>На карту</a>
    </div>
  );
}

function Toasts() {
  const [items, setItems] = useState<Toast[]>([]);
  useEffect(() => onToast((t) => {
    setItems((x) => [...x.slice(-3), t]);
    setTimeout(() => setItems((x) => x.filter((y) => y.id !== t.id)), t.kind === 'xp' ? 1800 : 3600);
  }), []);
  return (
    <div class="toasts" aria-live="polite" role="status">
      {items.map((t) => (
        <div key={t.id} class={`toast ${t.kind}`}>
          <b>{t.title}</b>
          {t.body && <span>{t.body}</span>}
        </div>
      ))}
    </div>
  );
}

