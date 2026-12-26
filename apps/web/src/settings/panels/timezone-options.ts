import { i18n, intlLocale, t } from '@/i18n';

/** Названия городов помогают выбрать пояс, не запоминая английский IANA-код. */
const CITIES: Readonly<Record<string, string>> = {
  UTC: i18n('Всемирное время'),
  'Europe/Kaliningrad': i18n('Калининград'),
  'Europe/Moscow': i18n('Москва, Санкт-Петербург, Казань'),
  'Europe/Kirov': i18n('Киров'),
  'Europe/Volgograd': i18n('Волгоград'),
  'Europe/Astrakhan': i18n('Астрахань'),
  'Europe/Saratov': i18n('Саратов'),
  'Europe/Ulyanovsk': i18n('Ульяновск'),
  'Europe/Samara': i18n('Самара'),
  'Asia/Yekaterinburg': i18n('Екатеринбург, Уфа, Пермь, Челябинск, Тюмень'),
  'Asia/Omsk': i18n('Омск'),
  'Asia/Novosibirsk': i18n('Новосибирск'),
  'Asia/Novokuznetsk': i18n('Новокузнецк, Кемерово'),
  'Asia/Barnaul': i18n('Барнаул'),
  'Asia/Tomsk': i18n('Томск'),
  'Asia/Krasnoyarsk': i18n('Красноярск'),
  'Asia/Irkutsk': i18n('Иркутск, Улан-Удэ'),
  'Asia/Chita': i18n('Чита'),
  'Asia/Yakutsk': i18n('Якутск, Благовещенск'),
  'Asia/Khandyga': i18n('Хандыга'),
  'Asia/Vladivostok': i18n('Владивосток, Хабаровск'),
  'Asia/Ust-Nera': i18n('Усть-Нера'),
  'Asia/Magadan': i18n('Магадан'),
  'Asia/Sakhalin': i18n('Южно-Сахалинск'),
  'Asia/Srednekolymsk': i18n('Среднеколымск'),
  'Asia/Kamchatka': i18n('Петропавловск-Камчатский'),
  'Asia/Anadyr': i18n('Анадырь'),
  'Europe/London': i18n('Лондон'),
  'Europe/Berlin': i18n('Берлин'),
  'Europe/Paris': i18n('Париж'),
  'Europe/Rome': i18n('Рим'),
  'Europe/Madrid': i18n('Мадрид'),
  'Europe/Kyiv': i18n('Киев'),
  'Europe/Kiev': i18n('Киев'),
  'Europe/Minsk': i18n('Минск'),
  'Europe/Istanbul': i18n('Стамбул'),
  'Asia/Tbilisi': i18n('Тбилиси'),
  'Asia/Yerevan': i18n('Ереван'),
  'Asia/Baku': i18n('Баку'),
  'Asia/Almaty': i18n('Алматы'),
  'Asia/Tashkent': i18n('Ташкент'),
  'Asia/Dubai': i18n('Дубай'),
  'Asia/Bangkok': i18n('Бангкок'),
  'Asia/Shanghai': i18n('Шанхай, Пекин'),
  'Asia/Tokyo': i18n('Токио'),
  'Asia/Seoul': i18n('Сеул'),
  'Asia/Singapore': i18n('Сингапур'),
  'America/New_York': i18n('Нью-Йорк'),
  'America/Chicago': i18n('Чикаго'),
  'America/Denver': i18n('Денвер'),
  'America/Los_Angeles': i18n('Лос-Анджелес'),
  'Australia/Sydney': i18n('Сидней'),
};

const normalized = (value: string): string => value.toLocaleLowerCase(intlLocale()).replaceAll('ё', 'е').replaceAll('_', ' ');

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
  const city = CITIES[zone];
  const name = city ? `${t(city)} — ${zone}` : zone.replaceAll('_', ' ');
  const offset = utcOffset(zone);
  return offset ? `${name} (${offset})` : name;
}

export function filterTimezones(zones: readonly string[], query: string): string[] {
  const words = normalized(query).trim().split(/\s+/).filter(Boolean);
  return zones.filter((zone) => words.every((word) => normalized(timezoneLabel(zone)).includes(word)));
}
