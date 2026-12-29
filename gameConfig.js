// Настройки игры «ТапКапи» — можно менять название, цены и бонусы под себя.
module.exports = {
  gameName: 'ТапКапи',
  gameEmoji: '🍊',
  currencyName: 'монет',

  // Начальные характеристики
  startCoins: 0,
  baseTapPower: 1,          // сколько монет даёт 1 тап без улучшений
  baseMaxEnergy: 1000,      // максимум энергии
  baseEnergyRegen: 3,       // сколько энергии восстанавливается в секунду

  // Защита от читеров (проверяется на сервере, обмануть снаружи нельзя)
  maxTapsPerSecond: 30,     // скоростной потолок для защиты от скриптов (основной лимит — энергия)
  maxBatchTaps: 500,        // максимум тапов в одном пакете синхронизации

  // Пока игрок офлайн, пассивный доход копится максимум за 3 часа
  offlineCapSeconds: 3 * 3600,

  // Реферальная программа
  referralBonusCoins: 5000, // пригласившему за друга
  refereeBonusCoins: 1000,  // новичку за вход по ссылке друга
  maxReferralRewards: 100,  // максимум вознаграждений одному пригласившему

  // Награда за ежедневный вход (по дням подряд, 7-й день самый большой, потом цикл повторяется)
  dailyRewards: [150, 300, 600, 1200, 2500, 5000, 10000],

  // VIP-услуги (покупка за деньги через YooKassa; монетами это не является — монеты остаются внутриигровой валютой)
  vipPlans: [
    { id: 'vip1', name: 'VIP «Бета»', desc: 'Буст монет x1.5 на 30 дней', price: 300, currency: 'RUB', days: 30, multiplier: 1.5 },
    { id: 'vip2', name: 'VIP «Стандарт»', desc: 'Буст монет x2 на 90 дней', price: 750, currency: 'RUB', days: 90, multiplier: 2 },
    { id: 'vip3', name: 'VIP «Максимум»', desc: 'Буст монет x2.5 на 180 дней', price: 1400, currency: 'RUB', days: 180, multiplier: 2.5 }
  ],

  // Карточки улучшений:
  // kind: 'tap' (сила тапа), 'pps' (монет в секунду без кликов), 'maxEnergy', 'regen'
  // Итоговый бонус = power * уровень улучшения.
  upgrades: [
    { id: 'tap1', name: 'Удобные тапки',      desc: '+1 к силе тапа за уровень',      icon: '🧤', kind: 'tap',       power: 1,    baseCost: 40,      costMult: 1.5 },
    { id: 'tap2', name: 'Турбо-лапа',         desc: '+4 к силе тапа за уровень',      icon: '⚡', kind: 'tap',       power: 4,    baseCost: 350,     costMult: 1.55 },
    { id: 'tap3', name: 'Удар хвостом',       desc: '+20 к силе тапа за уровень',     icon: '💥', kind: 'tap',       power: 20,   baseCost: 4000,    costMult: 1.6 },
    { id: 'tap4', name: 'Золотая лапа',       desc: '+100 к силе тапа за уровень',    icon: '🐾', kind: 'tap',       power: 100,  baseCost: 60000,   costMult: 1.65 },

    { id: 'pps1', name: 'Травяная поляна',    desc: '+1 монета/сек за уровень',       icon: '🌿', kind: 'pps',       power: 1,    baseCost: 60,      costMult: 1.45 },
    { id: 'pps2', name: 'Лимонадная будка',   desc: '+4 монеты/сек за уровень',       icon: '🍋', kind: 'pps',       power: 4,    baseCost: 350,     costMult: 1.45 },
    { id: 'pps3', name: 'Кофейня капибар',    desc: '+18 монет/сек за уровень',       icon: '☕', kind: 'pps',       power: 18,   baseCost: 2200,    costMult: 1.45 },
    { id: 'pps4', name: 'Ферма апельсинов',   desc: '+90 монет/сек за уровень',       icon: '🍊', kind: 'pps',       power: 90,   baseCost: 18000,   costMult: 1.45 },
    { id: 'pps5', name: 'Суши-бар у пруда',   desc: '+450 монет/сек за уровень',      icon: '🍣', kind: 'pps',       power: 450,  baseCost: 150000,  costMult: 1.45 },
    { id: 'pps6', name: 'Банк травы',         desc: '+2500 монет/сек за уровень',     icon: '🏦', kind: 'pps',       power: 2500, baseCost: 1500000, costMult: 1.45 },

    { id: 'eng1', name: 'Соломенная лежанка', desc: '+500 к запасу энергии',          icon: '🛏️', kind: 'maxEnergy', power: 500,  baseCost: 200,     costMult: 1.5 },
    { id: 'eng2', name: 'Бассейн с травой',   desc: '+1 к восстановлению энергии/сек', icon: '🛁', kind: 'regen',     power: 1,    baseCost: 600,     costMult: 1.6 }
  ]
};
