/** Названия городов помогают выбрать пояс, не запоминая английский IANA-код. */
const CITIES: Readonly<Record<string, string>> = {
  UTC: 'Всемирное время',
  'Europe/Kaliningrad': 'Калининград',
  'Europe/Moscow': 'Москва, Санкт-Петербург, Казань',
  'Europe/Kirov': 'Киров',
  'Europe/Volgograd': 'Волгоград',
  'Europe/Astrakhan': 'Астрахань',
  'Europe/Saratov': 'Саратов',
  'Europe/Ulyanovsk': 'Ульяновск',
  'Europe/Samara': 'Самара',
  'Asia/Yekaterinburg': 'Екатеринбург, Уфа, Пермь, Челябинск, Тюмень',
  'Asia/Omsk': 'Омск',
  'Asia/Novosibirsk': 'Новосибирск',
  'Asia/Novokuznetsk': 'Новокузнецк, Кемерово',
  'Asia/Barnaul': 'Барнаул',
  'Asia/Tomsk': 'Томск',
  'Asia/Krasnoyarsk': 'Красноярск',
  'Asia/Irkutsk': 'Иркутск, Улан-Удэ',
  'Asia/Chita': 'Чита',
  'Asia/Yakutsk': 'Якутск, Благовещенск',
  'Asia/Khandyga': 'Хандыга',
  'Asia/Vladivostok': 'Владивосток, Хабаровск',
  'Asia/Ust-Nera': 'Усть-Нера',
  'Asia/Magadan': 'Магадан',
  'Asia/Sakhalin': 'Южно-Сахалинск',
  'Asia/Srednekolymsk': 'Среднеколымск',
  'Asia/Kamchatka': 'Петропавловск-Камчатский',
  'Asia/Anadyr': 'Анадырь',
  'Europe/London': 'Лондон',
  'Europe/Berlin': 'Берлин',
  'Europe/Paris': 'Париж',
  'Europe/Rome': 'Рим',
  'Europe/Madrid': 'Мадрид',
  'Europe/Kyiv': 'Киев',
  'Europe/Kiev': 'Киев',
  'Europe/Minsk': 'Минск',
  'Europe/Istanbul': 'Стамбул',
  'Asia/Tbilisi': 'Тбилиси',
  'Asia/Yerevan': 'Ереван',
  'Asia/Baku': 'Баку',
  'Asia/Almaty': 'Алматы',
  'Asia/Tashkent': 'Ташкент',
  'Asia/Dubai': 'Дубай',
  'Asia/Bangkok': 'Бангкок',
  'Asia/Shanghai': 'Шанхай, Пекин',
  'Asia/Tokyo': 'Токио',
  'Asia/Seoul': 'Сеул',
  'Asia/Singapore': 'Сингапур',
  'America/New_York': 'Нью-Йорк',
  'America/Chicago': 'Чикаго',
  'America/Denver': 'Денвер',
  'America/Los_Angeles': 'Лос-Анджелес',
  'Australia/Sydney': 'Сидней',
};

const normalized = (value: string): string => value.toLocaleLowerCase('ru-RU').replaceAll('ё', 'е').replaceAll('_', ' ');

// Смещение зависит от сезона. Не пересоздаём форматтер для каждого города при вводе буквы.
const offsets = new Map<string, { minute: number; label: string }>();
function utcOffset(zone: string): string {
  const minute = Math.floor(Date.now() / 60_000);
  const known = offsets.get(zone);
  if (known?.minute === minute) return known.label;
  try {
    const value = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' })
      .formatToParts(new Date()).find(part => part.type === 'timeZoneName')?.value;
    const label = value === 'GMT' ? 'UTC+00:00' : (value ?? '').replace('GMT', 'UTC');
    offsets.set(zone, { minute, label });
    return label;
  } catch { return ''; }
}

export function timezoneLabel(zone: string): string {
  const name = CITIES[zone] ? CITIES[zone] + ' — ' + zone : zone.replaceAll('_', ' ');
  const offset = utcOffset(zone);
  return offset ? `${name} (${offset})` : name;
}

export function filterTimezones(zones: readonly string[], query: string): string[] {
  const words = normalized(query).trim().split(/\s+/).filter(Boolean);
  return zones.filter((zone) => words.every((word) => normalized(timezoneLabel(zone)).includes(word)));
}
