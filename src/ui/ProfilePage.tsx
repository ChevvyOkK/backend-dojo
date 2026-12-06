import { useRef, useState } from 'preact/hooks';
import { ACHIEVEMENTS } from '../content/achievements';
import { ZONES } from '../content/zones';
import { BELTS, beltFor, toast } from '../core/game';
import { emptyProgress, getState, replaceState, sanitize, setState, useStore } from '../core/store';
import { streak } from '../core/dates';
import { play } from '../core/sound';

export function ProfilePage() {
  const s = useStore();
  const { belt, index } = beltFor(s.xp);
  const file = useRef<HTMLInputElement>(null);
  const [confirmReset, setConfirmReset] = useState(false);

  const exportJson = () => {
    const blob = new Blob([JSON.stringify(getState(), null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `backend-dojo-progress-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  const importJson = async (f: File) => {
    try {
      const data = sanitize(JSON.parse(await f.text()));
      replaceState(data);
      toast({ kind: 'info', title: 'Прогресс загружен', body: `${data.xp} XP, ${Object.keys(data.cards).length} карточек` });
    } catch {
      toast({ kind: 'info', title: 'Не удалось прочитать файл', body: 'Нужен JSON, выгруженный из Backend Dojo' });
    }
  };

  return (
    <div class="stack">
      <div class="page-head">
        <span class="seal" aria-hidden="true">人</span>
        <div class="grow">
          <h1 style="margin:0">Профиль</h1>
          <p>{belt.name} · {s.xp} XP · серия {streak(s.activeDays)} дн · активных дней {s.activeDays.length}</p>
        </div>
      </div>
      <div class="panel">
        <h3>Пояса</h3>
        <div class="row" style="gap:6px">
          {BELTS.map((b, i) => (
            <span key={b.name} class={`tag ${i <= index ? 'good' : ''}`} title={`${b.min} XP`}>
              <i class="belt-chip" style={`display:inline-block;vertical-align:middle;margin-right:4px;background:${b.color}`} />{b.name}
            </span>
          ))}
        </div>
      </div>
      <div class="panel">
        <h3>Зоны</h3>
        <table class="data">
          <thead><tr><th>Зона</th><th>Испытания</th><th>Босс</th></tr></thead>
          <tbody>
            {ZONES.map((z) => (
              <tr key={z.id}><td>{z.num}. {z.title}</td><td>{s.stars[z.id]?.length ?? 0}/{z.challenges.length}</td><td>{s.boss[z.id] ? '印' : '—'}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
      <div class="panel">
        <h3>Достижения · {Object.keys(s.achievements).length}/{ACHIEVEMENTS.length}</h3>
        <div class="ach-grid">
          {ACHIEVEMENTS.map((a) => (
            <div key={a.id} class={`ach ${s.achievements[a.id] ? 'on' : ''}`}>
              <div class="ico" aria-hidden="true">{a.icon}</div>
              <b>{a.title}</b>
              <span>{a.description}</span>
            </div>
          ))}
        </div>
      </div>
      <div class="panel stack">
        <h3>Настройки</h3>
        <label class="toggle"><input type="checkbox" checked={s.settings.sound} onChange={(e) => { const v = (e.target as HTMLInputElement).checked; setState((d) => { d.settings.sound = v; }); if (v) setTimeout(() => play('good'), 50); }} /><span><b>Звук</b> · короткие сигналы WebAudio</span></label>
        <label class="toggle"><input type="checkbox" checked={s.settings.reducedMotion} onChange={(e) => { const v = (e.target as HTMLInputElement).checked; setState((d) => { d.settings.reducedMotion = v; }); }} /><span><b>Меньше анимаций</b></span></label>
      </div>
      <div class="panel stack">
        <h3>Сохранение</h3>
        <p class="small muted" style="margin:0">Прогресс хранится только в этом браузере (localStorage). Чтобы перенести его с ноутбука на телефон, выгрузи JSON и загрузи на другом устройстве.</p>
        <div class="row">
          <button onClick={exportJson}>Выгрузить JSON</button>
          <button onClick={() => file.current?.click()}>Загрузить JSON</button>
          <input ref={file} type="file" accept="application/json,.json" class="sr-only" aria-label="Файл прогресса" onChange={(e) => { const f = (e.target as HTMLInputElement).files?.[0]; if (f) void importJson(f); (e.target as HTMLInputElement).value = ''; }} />
        </div>
        {!confirmReset ? (
          <button class="small ghost" onClick={() => setConfirmReset(true)}>Сбросить весь прогресс…</button>
        ) : (
          <div class="callout bad row">
            <span class="grow small">Удалить XP, звёзды, карточки и план без возможности восстановления?</span>
            <button class="small" onClick={() => { replaceState(emptyProgress()); setConfirmReset(false); }}>Да, сбросить</button>
            <button class="small" onClick={() => setConfirmReset(false)}>Отмена</button>
          </div>
        )}
      </div>
    </div>
  );
}
