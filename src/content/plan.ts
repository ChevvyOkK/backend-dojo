// A 4-week plan, 30–60 minutes a day. Every task points at a zone and at real files in the repos.
export interface PlanLink { label: string; zone?: string; route?: string; repo?: string; path?: string; url?: string }
export interface PlanDay { id: string; title: string; minutes: number; do: string; links: PlanLink[] }
export interface PlanWeek { n: number; title: string; goal: string; days: PlanDay[] }

const gh = (repo: string, path: string, label?: string): PlanLink => ({ label: label ?? path.split('/').pop()!, repo, path });
const zone = (z: string, label: string): PlanLink => ({ label, zone: z });
const dojo = (label = 'Карточки'): PlanLink => ({ label, route: '/dojo' });

export const PLAN: PlanWeek[] = [
  {
    n: 1,
    title: 'Транзакции и конкурентность',
    goal: 'Объяснить вслух за 2 минуты: уровни изоляции, lost update, FOR UPDATE по возрастанию id, deadlock.',
    days: [
      { id: 'w1d1', title: 'Сломай банк', minutes: 35, do: 'Зона 1, стратегия «наивно»: устрой lost update своими руками, затем найди то же самое через «Злой планировщик». Запиши одним предложением, почему проверка в коде не спасает.', links: [zone('bank', 'Банк гонок'), gh('ragemp-rp-server', 'src/server/modules/bank/bank.repository.ts')] },
      { id: 'w1d2', title: 'Условный UPDATE и affectedRows', minutes: 40, do: 'Прочитай changeMoney в money.ts и changeMoney в economy.repository.ts. Найди проверку affectedRows и комментарий про UNSIGNED. В зоне 1 пройди «двойной клик» стратегией «условный UPDATE» и проверь все чередования.', links: [gh('ragemp-rp-server', 'src/server/modules/character/money.ts'), gh('fivem-rp-economy', 'src/server/economy/economy.repository.ts'), zone('bank', 'Банк гонок')] },
      { id: 'w1d3', title: 'Deadlock и граф ожиданий', minutes: 45, do: 'Сценарий «встречные переводы»: поймай deadlock на стратегии FOR UPDATE (from→to), затем убери его сортировкой по id. Открой интеграционный тест встречных переводов и найди, что он проверяет.', links: [zone('bank', 'Банк гонок'), gh('fivem-rp-economy', 'tests/integration/economy.repository.test.ts')] },
      { id: 'w1d4', title: 'Уровни изоляции', minutes: 40, do: 'Песочница изоляции: три аномалии на RC и RR, в InnoDB и PostgreSQL. Прочитай комментарий о READ COMMITTED и gap-блокировках в inventory.repository.ts.', links: [zone('bank', 'Песочница изоляции'), gh('ragemp-rp-server', 'src/server/modules/inventory/inventory.repository.ts')] },
      { id: 'w1d5', title: 'Версии против устаревших снимков', minutes: 40, do: 'Прочитай lockInventories и тесты { ok: 1, stale: 19 }. Ответь себе: почему блокировок недостаточно и зачем версия? Почему id инвентаря в ascii_bin?', links: [gh('fivem-rp-inventory', 'src/server/inventory/inventory.repository.ts'), gh('fivem-rp-inventory', 'tests/integration/inventory.repository.test.ts'), gh('fivem-rp-inventory', 'sql/install.sql')] },
      { id: 'w1d6', title: 'Карточки недели + босс', minutes: 35, do: 'Повтори все карточки по транзакциям и FiveM. Победи босса зоны 1. Одну карточку ответь вслух на диктофон и переслушай.', links: [dojo(), zone('bank', 'Босс зоны 1')] },
      { id: 'w1d7', title: 'Своими руками', minutes: 60, do: 'Мини-фича: добавь в fivem-rp-economy (или локальную копию) тест, который ловит отсутствие сортировки id: убери сортировку и убедись, что тест встречных переводов падает с 1213. Верни как было.', links: [gh('fivem-rp-economy', 'tests/integration/economy.repository.test.ts')] },
    ],
  },
  {
    n: 2,
    title: 'Сообщения и HookFlow',
    goal: 'Провести собеседника по пути события в HookFlow и по таблице отказов, не заглядывая в код.',
    days: [
      { id: 'w2d1', title: 'Двойная запись и outbox', minutes: 40, do: 'Зона 3, уровень «Брокер лёг»: сначала проиграй без outbox и посчитай потери, потом включи outbox и confirms. Прочитай ADR 0003.', links: [zone('hookflow', 'Фабрика сообщений'), gh('hookflow', 'docs/adr/0003-transactional-outbox-per-delivery.md')] },
      { id: 'w2d2', title: 'Relay и SKIP LOCKED', minutes: 40, do: 'Прочитай relay.ts и publisher.ts. Найди, где ждётся confirm и где ставится published_at. Объясни окно «confirm пришёл, COMMIT не успел».', links: [gh('hookflow', 'packages/core/src/relay.ts'), gh('hookflow', 'packages/core/src/publisher.ts'), gh('hookflow', 'docs/review-M3.md')] },
      { id: 'w2d3', title: 'Ack и идемпотентность', minutes: 45, do: 'Уровень «Воркер упал». Найди в consumer.ts момент ack. Ответь: какой дубль закрывает проверка pending, а какой только webhook-id?', links: [zone('hookflow', 'Фабрика сообщений'), gh('hookflow', 'apps/worker/src/consumer.ts')] },
      { id: 'w2d4', title: 'Ретраи, TTL, DLX, jitter', minutes: 45, do: 'Уровень «Получатель 500»: сравни пик ретраев с jitter и без. Прочитай ADR 0004, schedule.ts и topology.ts. Посчитай опоздание head-of-line на уровне 10 ч.', links: [zone('hookflow', 'Фабрика сообщений'), gh('hookflow', 'docs/adr/0004-retry-jitter-and-delivery-guarantees.md'), gh('hookflow', 'packages/core/src/schedule.ts'), gh('hookflow', 'packages/core/src/topology.ts')] },
      { id: 'w2d5', title: 'SSRF и DNS rebinding', minutes: 40, do: 'Прочитай раздел SSRF в security.md и guardedFetch.ts. Нарисуй на бумаге три слоя проверки и где закрывается rebinding.', links: [gh('hookflow', 'docs/security.md'), gh('hookflow', 'apps/worker/src/guardedFetch.ts'), gh('hookflow', 'packages/core/src/ssrf.ts')] },
      { id: 'w2d6', title: 'Хаос + босс', minutes: 40, do: 'Пройди уровень «Хаос» в зоне 3 и босса. Прочитай раздел «Что происходит, когда отказывает зависимость» в interview-notes HookFlow.', links: [zone('hookflow', 'Хаос-уровень'), gh('hookflow', 'docs/interview-notes.md')] },
      { id: 'w2d7', title: 'Своими руками + пробное', minutes: 60, do: 'Прочитай ADR 0007 (LISTEN/NOTIFY) и бенчмарк. Затем пробное собеседование по HookFlow в Додзё (5 вопросов).', links: [gh('hookflow', 'docs/adr/0007-listen-notify-relay-wakeup.md'), gh('hookflow', 'docs/benchmark/README.md'), dojo('Пробное собеседование')] },
    ],
  },
  {
    n: 3,
    title: 'Node.js изнутри и VM на C++',
    goal: 'Объяснить event loop и историю с bcrypt с цифрами; объяснить замыкания, upvalue и mark-and-sweep.',
    days: [
      { id: 'w3d1', title: 'Event loop руками', minutes: 35, do: 'Зона 2: реши все задачи на порядок вывода. Добейся трёх верных подряд.', links: [zone('loop', 'Арена event loop')] },
      { id: 'w3d2', title: 'bcrypt и хвост p95', minutes: 45, do: 'Симулятор bcrypt: найди хвост, убери его пулом воркеров. Прочитай auth.password.ts (пул, fallback, least busy) и bcrypt.worker.ts (почему hashSync).', links: [zone('loop', 'Симулятор bcrypt'), gh('ragemp-rp-server', 'src/server/modules/auth/auth.password.ts'), gh('ragemp-rp-server', 'src/server/modules/auth/bcrypt.worker.ts')] },
      { id: 'w3d3', title: 'Методика нагрузочного теста', minutes: 40, do: 'Прочитай ecosystem-case.md: цифры CI и повтора, почему отличаются, coordinated omission. Перескажи вслух за 2 минуты.', links: [gh('ragemp-rp-server', 'docs/ecosystem-case.md'), dojo()] },
      { id: 'w3d4', title: 'Лексер, Pratt, байткод', minutes: 45, do: 'Зона 5: введи несколько выражений и посмотри токены, AST и байткод. Открой parser.cpp и найди таблицу приоритетов и synchronize.', links: [zone('vm', 'Мастерская VM'), gh('miniscript', 'src/parser.cpp'), gh('miniscript', 'docs/bytecode.md')] },
      { id: 'w3d5', title: 'Замыкания и upvalue', minutes: 45, do: 'Пройди по шагам программу со счётчиком, поймай момент закрытия upvalue. Найди captureUpvalue и closeUpvalues в vm.cpp.', links: [zone('vm', 'Мастерская VM'), gh('miniscript', 'src/vm.cpp')] },
      { id: 'w3d6', title: 'Mark-and-sweep', minutes: 40, do: 'Запусти сборку в зоне 5, посмотри корни и помеченные объекты. Прочитай review-M5 и test_gc.cpp. Ответь, зачем --gc-stress.', links: [zone('vm', 'Мастерская VM'), gh('miniscript', 'docs/review-M5.md'), gh('miniscript', 'tests/test_gc.cpp')] },
      { id: 'w3d7', title: 'Своими руками', minutes: 60, do: 'Задание из review-M4: суперинструкция ADD_LOCALS или оператор % в MiniScript. Хотя бы спроектируй на бумаге: опкод, компилятор, VM, тест. Победи боссов зон 2 и 5.', links: [gh('miniscript', 'docs/review-M4.md'), zone('loop', 'Босс зоны 2'), zone('vm', 'Босс зоны 5')] },
    ],
  },
  {
    n: 4,
    title: 'Неткод, хранилище и пробные собеседования',
    goal: 'Prediction/reconciliation, seq/ack, WAL и восстановление, Bloom; три пробных собеседования.',
    days: [
      { id: 'w4d1', title: 'Prediction и reconciliation', minutes: 40, do: 'Зона 4: включай механизмы по одному при 150 мс и 10% потерь. Прочитай predictor.hpp и ADR 0002. Потрогай живое демо.', links: [zone('netcode', 'Лаборатория неткода'), gh('swarm-arena-netcode', 'src/client/predictor.hpp'), { label: 'WASM-демо', url: 'https://chevvyokk.github.io/swarm-arena-netcode/' }] },
      { id: 'w4d2', title: 'seq, ack_bits, надёжный канал', minutes: 40, do: 'Головоломка «через ноль» в зоне 4. Прочитай protocol.md: заголовок, надёжный канал, challenge-токен.', links: [zone('netcode', 'Через ноль'), gh('swarm-arena-netcode', 'docs/protocol.md')] },
      { id: 'w4d3', title: 'LSM своими глазами', minutes: 40, do: 'Зона 6: доведи до flush и компактации, удали ключ и найди tombstone. Прочитай README StrataDB и ADR 0002.', links: [zone('storage', 'Башня хранения'), gh('stratadb', 'README.md'), gh('stratadb', 'docs/adr/0002-compaction.md')] },
      { id: 'w4d4', title: 'WAL и kill -9', minutes: 45, do: 'Урони процесс посреди записи и восстанови базу. Прочитай wal.cpp (три break в replay), format.md и crash_harness.cpp.', links: [zone('storage', 'Рваный хвост'), gh('stratadb', 'src/wal.cpp'), gh('stratadb', 'docs/format.md'), gh('stratadb', 'tools/crash_harness.cpp')] },
      { id: 'w4d5', title: 'Пробное: смешанное', minutes: 45, do: 'Пробное собеседование «все проекты». Слабые темы из итога повтори в карточках.', links: [dojo('Пробное собеседование')] },
      { id: 'w4d6', title: 'Пробное: флагман', minutes: 45, do: 'Пробное по HookFlow или MiniScript. Затем три ⭐-вопроса из KNOWLEDGE_GAPS вслух по 2 минуты.', links: [dojo('Пробное собеседование')] },
      { id: 'w4d7', title: 'Финал', minutes: 60, do: 'Победи оставшихся боссов. Пробное по RAGE MP. Отметь в KNOWLEDGE_GAPS, что можешь объяснить без подсказок.', links: [{ label: 'Карта', route: '/' }, dojo('Пробное собеседование')] },
    ],
  },
];

export const ALL_DAYS = PLAN.flatMap((w) => w.days);
