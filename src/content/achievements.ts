import type { Progress } from '../core/store';

export interface Achievement {
  id: string;
  title: string;
  description: string;
  icon: string;
  /** Automatic check; achievements without it are unlocked explicitly by a zone. */
  check?: (s: Progress, extra: { streak: number }) => boolean;
}

const c = (s: Progress, k: string) => s.counters[k] ?? 0;
const totalStars = (s: Progress) => Object.values(s.stars).reduce((n, v) => n + v.length, 0);

export const ACHIEVEMENTS: Achievement[] = [
  { id: 'first-step', title: 'Первый шаг', description: 'Заработать первые XP', icon: '一', check: (s) => s.xp > 0 },
  { id: 'duper', title: 'Дюпер', description: 'Своими руками устроить lost update в банке', icon: '盗' },
  { id: 'deadlock', title: 'Объятия смерти', description: 'Увидеть deadlock и цикл в графе ожиданий', icon: '鎖' },
  { id: 'model-checker', title: 'Модель-чекер', description: 'Проверить стратегию на всех чередованиях', icon: '網' },
  { id: 'isolation', title: 'Изолятор', description: 'Предсказать исход всех трёх аномалий изоляции', icon: '隔', check: (s) => c(s, 'iso-correct') >= 3 },
  { id: 'zero-loss', title: 'Ноль потерь', description: 'Пройти хаос-уровень HookFlow: 0 потерь, 0 дублей', icon: '零' },
  { id: 'loop-seer', title: 'Провидец цикла', description: 'Верно предсказать порядок вывода 5 раз', icon: '環', check: (s) => c(s, 'loop-correct') >= 5 },
  { id: 'unblocker', title: 'Разблокировщик', description: 'Убрать хвост p95 пулом воркеров', icon: '解' },
  { id: 'compiler', title: 'Компилятор', description: 'Собрать байткод, который считает нужное число', icon: '譯' },
  { id: 'collector', title: 'Сборщик', description: 'Запустить mark-and-sweep и освободить мусор', icon: '掃' },
  { id: 'survivor', title: 'Выживший', description: 'Восстановить базу после рваного хвоста WAL', icon: '甦' },
  { id: 'false-positive', title: 'Ложная тревога', description: 'Поймать ложное срабатывание Bloom-фильтра', icon: '幻' },
  { id: 'smooth', title: 'Без лагов', description: 'Плавное движение при 150 мс и 10% потерь', icon: '滑' },
  { id: 'wraparound', title: 'Через ноль', description: 'Решить головоломку переполнения sequence number', icon: '輪' },
  { id: 'cards-25', title: 'Карточник', description: '25 повторений карточек', icon: '札', check: (s) => s.reviews >= 25 },
  { id: 'cards-150', title: 'Память дракона', description: '150 повторений карточек', icon: '龍', check: (s) => s.reviews >= 150 },
  { id: 'mock-1', title: 'На ковре', description: 'Пройти пробное собеседование', icon: '試', check: (s) => s.mocks.length >= 1 },
  { id: 'mock-80', title: 'Уверенный ответ', description: 'Пробное собеседование на 80% и выше', icon: '勝', check: (s) => s.mocks.some((m) => m.score >= 0.8) },
  { id: 'streak-3', title: 'Три дня подряд', description: 'Серия 3 дня', icon: '三', check: (_s, e) => e.streak >= 3 },
  { id: 'streak-7', title: 'Неделя пути', description: 'Серия 7 дней', icon: '七', check: (_s, e) => e.streak >= 7 },
  { id: 'plan-week', title: 'Неделя плана', description: 'Закрыть 6 задач учебного плана', icon: '週', check: (s) => Object.keys(s.plan).length >= 6 },
  { id: 'stars-10', title: 'Созвездие', description: 'Собрать 10 звёзд испытаний', icon: '星', check: (s) => totalStars(s) >= 10 },
  { id: 'boss-3', title: 'Гроза боссов', description: 'Победить трёх боссов', icon: '鬼', check: (s) => Object.values(s.boss).filter(Boolean).length >= 3 },
  { id: 'night-owl', title: 'Ночная сова', description: 'Учиться после полуночи', icon: '梟' },
];
