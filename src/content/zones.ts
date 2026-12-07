export interface ChallengeDef { id: string; title: string; hint: string }
export interface ZoneDef {
  id: string;
  num: number;
  title: string;
  kanji: string;
  tagline: string;
  project: string;
  challenges: ChallengeDef[];
}

export const ZONES: ZoneDef[] = [
  {
    id: 'bank', num: 1, title: 'Банк гонок', kanji: '銀', project: 'ragemp-rp-server · fivem-rp-economy',
    tagline: 'Два перевода одновременно. Lost update, двойное списание, deadlock и граф ожиданий.',
    challenges: [
      { id: 'dupe', title: 'Устрой дюп сам', hint: 'Стратегия «наивно», два перевода по 80. Шагай T1 и T2 так, чтобы оба прочитали баланс до записи.' },
      { id: 'ledger', title: 'Инвариант журнала держится', hint: 'Подбери стратегию, при которой проверка всех чередований не находит ни одного нарушения.' },
      { id: 'deadlock', title: 'Встречные переводы без deadlock', hint: 'A→B и B→A одновременно: 0 нарушений и 0 дедлоков на всех чередованиях.' },
      { id: 'isolation', title: 'Песочница изоляции', hint: 'Предскажи исход трёх аномалий (неповторяемое чтение, фантом, lost update).' },
    ],
  },
  {
    id: 'loop', num: 2, title: 'Арена event loop', kanji: '環', project: 'ragemp-rp-server · rp-loadtest',
    tagline: 'Стек вызовов, микро- и макрозадачи. Почему bcrypt в главном потоке тормозит всех игроков.',
    challenges: [
      { id: 'predict3', title: 'Три верных предсказания', hint: 'Угадай порядок вывода в трёх задачах подряд.' },
      { id: 'tail', title: 'Найди хвост', hint: 'В симуляторе bcrypt добейся p95 > 100 мс на главном потоке.' },
      { id: 'workers', title: 'Убери хвост', hint: 'Сохрани cost 10 и сделай p95 игровых операций ниже 20 мс.' },
    ],
  },
  {
    id: 'hookflow', num: 3, title: 'Фабрика сообщений', kanji: '流', project: 'hookflow',
    tagline: 'API → outbox → relay → RabbitMQ → воркер → получатель. Ломай и чини доставку.',
    challenges: [
      { id: 'broker', title: 'Брокер лёг', hint: 'Брокер недоступен во время приёма. 0 потерянных событий.' },
      { id: 'crash', title: 'Воркер упал', hint: 'Воркер падает после отправки, но до ack. 0 потерь и 0 дублей у получателя.' },
      { id: 'receiver', title: 'Получатель 500', hint: 'Получатель лежит, один endpoint сломан навсегда. 0 потерь, пик ретраев не выше 7 за тик.' },
      { id: 'chaos', title: 'Хаос', hint: 'Все отказы сразу. 0 потерь, 0 дублей.' },
    ],
  },
  {
    id: 'netcode', num: 4, title: 'Лаборатория неткода', kanji: '網', project: 'swarm-arena-netcode',
    tagline: 'Задержка, потери, предсказание, reconciliation, интерполяция и переполнение seq.',
    challenges: [
      { id: 'feel', title: 'Отзывчивость', hint: 'При RTT 150 мс ввод должен отображаться без задержки.' },
      { id: 'smooth', title: 'Плавно при 150 мс и 10% потерь', hint: 'Мелкие поправки, плавные чужие игроки, ввод без задержки.' },
      { id: 'seq', title: 'Через ноль', hint: 'Реши 6 задач на сравнение seq после переполнения и ack_bits.' },
    ],
  },
  {
    id: 'vm', num: 5, title: 'Мастерская VM', kanji: '機', project: 'miniscript',
    tagline: 'Токены → AST → байткод → стековая VM. Замыкания, upvalue и mark-and-sweep.',
    challenges: [
      { id: 'asm', title: 'Ассемблер', hint: 'Собери байткод, который печатает нужное число.' },
      { id: 'closure', title: 'Замыкание', hint: 'Пройди по шагам программу со счётчиком и найди закрытие upvalue.' },
      { id: 'gc', title: 'Сборщик мусора', hint: 'Запусти mark-and-sweep и освободи хотя бы один объект.' },
    ],
  },
  {
    id: 'storage', num: 6, title: 'Башня хранения', kanji: '蔵', project: 'stratadb',
    tagline: 'WAL, memtable, SSTable, tombstone, tiered-компактация, Bloom-фильтр и kill -9.',
    challenges: [
      { id: 'flush', title: 'Первый flush', hint: 'Заполни memtable, чтобы она сбросилась в SSTable.' },
      { id: 'compact', title: 'Компактация', hint: 'Доведи tier 0 до слияния в tier 1.' },
      { id: 'crash', title: 'Рваный хвост', hint: 'Урони процесс посреди записи и восстанови базу без потери подтверждённых записей.' },
      { id: 'bloom', title: 'Ложная тревога', hint: 'Найди ключ, на котором Bloom-фильтр ошибся.' },
    ],
  },
];

export const zoneById = (id: string) => ZONES.find((z) => z.id === id);
