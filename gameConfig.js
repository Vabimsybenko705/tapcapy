// Настройки игры «ТапМишка» — можно менять название, цены и бонусы под себя.
module.exports = {
  tokenSymbol: '$MISHKA',
  tokenName: 'Mishka Token',
  listingStatus: 'Скоро листинг (TGE/airdrop в разработке)',
  gameName: 'ТапМишка',
  gameEmoji: '🐻',
  currencyName: '$MISHKA',

  // Начальные характеристики
  startCoins: 0,
  baseTapPower: 1,          // базовая сила тапа
  baseMaxEnergy: 1000,      // максимум энергии
  baseEnergyRegen: 2,       // восстановление энергии в секунду (чуть медленнее)

  // Защита от читеров
  maxTapsPerSecond: 30,
  maxBatchTaps: 500,

  // Офлайн-доход
  offlineCapSeconds: 3 * 3600,

  // Реферальная программа
  referralBonusCoins: 5000,
  refereeBonusCoins: 1000,
  maxReferralRewards: 100,

  // Награды за ежедневный вход
  dailyRewards: [150, 300, 600, 1200, 2500, 5000, 10000],

  // Каталог улучшений (магазин дешевле, но прокачка силы тапа даёт меньше)
  upgrades: [
    { id: 'tap1', name: 'Ловкие лапки',      desc: '+1 к силе тапа за уровень',      icon: '👆', kind: 'tap',       power: 1,   baseCost: 20,      costMult: 1.35 },
    { id: 'tap2', name: 'Крепкая ложка',     desc: '+2 к силе тапа за уровень',      icon: '🥄', kind: 'tap',       power: 2,   baseCost: 120,     costMult: 1.4 },
    { id: 'tap3', name: 'Сила мишки',        desc: '+8 к силе тапа за уровень',      icon: '💪', kind: 'tap',       power: 8,   baseCost: 1200,    costMult: 1.45 },
    { id: 'tap4', name: 'Золотая лапа',      desc: '+25 к силе тапа за уровень',     icon: '✨', kind: 'tap',       power: 25,  baseCost: 15000,   costMult: 1.5 },

    { id: 'pps1', name: 'Кружка чая',        desc: '+1 монета/сек за уровень',       icon: '☕', kind: 'pps',       power: 1,    baseCost: 30,      costMult: 1.35 },
    { id: 'pps2', name: 'Лимонная бочка',    desc: '+3 монеты/сек за уровень',       icon: '🍋', kind: 'pps',       power: 3,    baseCost: 180,     costMult: 1.38 },
    { id: 'pps3', name: 'Кофейня мишек',     desc: '+12 монет/сек за уровень',       icon: '☕', kind: 'pps',       power: 12,   baseCost: 1200,    costMult: 1.4 },
    { id: 'pps4', name: 'Рынок апельсинов',  desc: '+60 монет/сек за уровень',       icon: '🏪', kind: 'pps',       power: 60,   baseCost: 9000,    costMult: 1.42 },
    { id: 'pps5', name: 'Мини-банк в пруду', desc: '+300 монет/сек за уровень',      icon: '🏦', kind: 'pps',       power: 300,  baseCost: 70000,   costMult: 1.45 },
    { id: 'pps6', name: 'Город мишек',       desc: '+1500 монет/сек за уровень',     icon: '🌆', kind: 'pps',       power: 1500, baseCost: 600000,  costMult: 1.48 },

    { id: 'eng1', name: 'Большая кружка',    desc: '+500 к лимиту энергии',          icon: '🔋', kind: 'maxEnergy', power: 500,  baseCost: 100,     costMult: 1.35 },
    { id: 'eng2', name: 'Отдых в тишине',    desc: '+1 к восстановлению энергии/сек', icon: '🌿', kind: 'regen',     power: 1,    baseCost: 250,     costMult: 1.45 }
  ],

  // VIP-тарифы (оплата через Telegram Stars)
  vipPlans: [
    { id: 'vip1', name: 'VIP «Бета»',      desc: 'Буст монет x1.5 на 30 дней',  stars: 100, days: 30,  multiplier: 1.5 },
    { id: 'vip2', name: 'VIP «Стандарт»',  desc: 'Буст монет x2 на 90 дней',    stars: 200, days: 90,  multiplier: 2 },
    { id: 'vip3', name: 'VIP «Максимум»',  desc: 'Буст монет x2.5 на 180 дней', stars: 500, days: 180, multiplier: 2.5 }
  ],

  // Задания для фарма $MISHKA
  tasks: [
    { id: 'tap_1000', title: 'Сделать 1 000 тапов', reward: 5000, type: 'manual' },
    { id: 'invite_1', title: 'Пригласить 1 друга', reward: 20000, type: 'manual' },
    { id: 'join_channel', title: 'Подписаться на канал проекта', reward: 10000, type: 'manual', url: 'https://t.me/tapcapy_game_bot' },
    { id: 'daily_3', title: 'Зайти 3 дня подряд', reward: 15000, type: 'manual' }
  ],

  shopItems: [
    { id: 'starter_29', type: 'consumable', name: 'Стартовый пакет', desc: 'Мгновенно +25 000 $MISHKA и +2000 энергии', stars: 29, rewardCoins: 25000, rewardEnergy: 2000 },
    { id: 'energy_49',  type: 'consumable', name: 'Энергобуст',      desc: '+5000 энергии прямо сейчас', stars: 49, rewardCoins: 0, rewardEnergy: 5000 },
    { id: 'boost_99',   type: 'boost',      name: 'Буст x2 на 24 часа', desc: 'x2 к заработку монет на 24 часа', stars: 99, multiplier: 2, durationHours: 24 }
  ],

  partnerTasks: [
    { id: 'partner_tapmishka_channel', title: 'Подписаться на канал TapMishka', reward: 15000, url: 'https://t.me/tapcapy_game_bot', note: 'Рекламное задание' },
    { id: 'partner_invite_3', title: 'Пригласить 3 друзей', reward: 50000, url: '', note: 'Партнёрский бонус' }
  ],

  tokenomics: {
    totalSupply: 1000000000,
    symbol: 'MISHKA',
    network: 'TON (Jetton)',
    distribution: [
      { label: 'Airdrop игрокам', percent: 60 },
      { label: 'Ликвидность/листинг', percent: 15 },
      { label: 'Команда и разработка', percent: 10 },
      { label: 'Маркетинг и партнёрства', percent: 10 },
      { label: 'Резерв', percent: 5 }
    ]
  }
};
