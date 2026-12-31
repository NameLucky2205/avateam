/**
 * Чей это отправитель — для правил «рассылка» и «спам» в ящике поддержки.
 *
 * Было (23.11.2026): рассыльщик пишет каждый раз с нового поддомена —
 * kp@s3.promo.example, kp@s17.promo.example, kp@smtp-01.promo.example. Повтор
 * рассылки искали по домену целиком (s3.promo.example ≠ s6.promo.example), и девять
 * писем подряд стали девятью обращениями.
 *
 * Стало: отправитель — основной домен (promo.example), как в правилах почты
 * (rules.ts: правило на домен ловит и поддомены). Основной домен — по списку
 * публичных суффиксов (tldts): у minzdrav.gov.ru это он сам, а не gov.ru. У
 * бесплатной почты (gmail.com, mail.ru, outlook.com) — сам адрес: из-за одного
 * спамера на outlook.com нельзя перестать принимать письма всех клиентов с
 * outlook.com.
 */

import { getDomain } from 'tldts';

/**
 * Бесплатная почта — по названию сервиса в основном домене, в любой зоне
 * (gmail.com, yahoo.co.uk, mail.ru, ukr.net, tut.by): домен общий для
 * миллионов людей, узнаём только по адресу. Лишнее название здесь только
 * сужает блокировку до адреса — поэтому список с запасом.
 */
const PUBLIC_MAIL_BRANDS: ReadonlySet<string> = new Set([
  'gmail', 'googlemail', 'outlook', 'hotmail', 'live', 'msn', 'icloud', 'me', 'mac', 'yahoo', 'ymail', 'aol',
  'gmx', 'web', 'proton', 'protonmail', 'pm', 'tutanota', 'tuta', 'zoho', 'fastmail', 'mailfence', 'hey', 'duck',
  'mail', 'bk', 'list', 'inbox', 'internet', 'yandex', 'ya', 'rambler', 'lenta', 'autorambler', 'myrambler', 'ro',
  'qip', 'pochta', 'ngs', 'e1', 'ukr', 'i', 'meta', 'bigmir', 'tut', 'qq', '163', '126', 'yeah', 'naver', 'daum',
  'seznam', 'wp', 'o2', 'interia', 'onet', 'libero', 'orange', 'free', 'laposte', 't-online', 'freenet',
]);

/**
 * Российские зоны второго уровня, которых нет в списке публичных суффиксов
 * (tldts): организации на nnov.ru или kazan.ru — разные, и «Спам» одной не
 * должен закрыть дорогу всему региону. Лишняя зона здесь только сужает ключ —
 * поэтому список с запасом.
 */
const RU_ZONES: ReadonlySet<string> = new Set([
  'ac', 'com', 'edu', 'gov', 'int', 'mil', 'net', 'org', 'pp', 'test',
  'adygeya', 'altai', 'amur', 'amursk', 'arkhangelsk', 'astrakhan', 'baikal', 'bashkiria', 'belgorod', 'bir',
  'bryansk', 'buryatia', 'cbg', 'chel', 'chelyabinsk', 'chita', 'chukotka', 'chuvashia', 'cmw', 'dagestan', 'dudinka',
  'e-burg', 'ekb', 'grozny', 'irkutsk', 'ivanovo', 'izhevsk', 'jamal', 'jar', 'joshkar-ola', 'k-uralsk', 'kalmykia',
  'kaluga', 'kamchatka', 'karelia', 'kazan', 'kchr', 'kemerovo', 'khabarovsk', 'khakassia', 'khv', 'kirov', 'kms',
  'koenig', 'komi', 'kostroma', 'krasnodar', 'krasnoyarsk', 'kuban', 'kurgan', 'kursk', 'kuzbass', 'lipetsk',
  'magadan', 'magnitka', 'mari', 'mari-el', 'marine', 'mordovia', 'msk', 'murmansk', 'mytis', 'nakhodka', 'nalchik',
  'nkz', 'nnov', 'norilsk', 'nov', 'novosibirsk', 'nsk', 'omsk', 'orenburg', 'oryol', 'oskol', 'palana', 'penza',
  'perm', 'ptz', 'pyatigorsk', 'rnd', 'rostov', 'rubtsovsk', 'ryazan', 'sakhalin', 'samara', 'saratov', 'simbirsk',
  'smolensk', 'snz', 'spb', 'stavropol', 'stv', 'surgut', 'syzran', 'tambov', 'tatarstan', 'tlt', 'tom', 'tomsk',
  'tsaritsyn', 'tsk', 'tula', 'tuva', 'tver', 'tyumen', 'udm', 'udmurtia', 'ulan-ude', 'vdonsk', 'vladikavkaz',
  'vladimir', 'vladivostok', 'volgograd', 'vologda', 'voronezh', 'vrn', 'vyatka', 'yakutia', 'yamal', 'yaroslavl',
  'yekaterinburg', 'yuzhno-sakhalinsk', 'zgrad',
]);

/** Зона из нашего списка (kazan.ru, msk.su) — тогда основной домен на метку длиннее. */
function ruZoneOf(labels: readonly string[]): boolean {
  if (labels.length < 2) return false;
  const [zone, tld] = labels.slice(-2);
  return (tld === 'ru' || tld === 'su') && RU_ZONES.has(zone ?? '');
}

/** Основной домен: по списку публичных суффиксов, российские зоны — из своего списка. */
export function registrableDomain(host: string): string {
  const clean = host.trim().toLowerCase().replace(/\.$/, '');
  const labels = clean.split('.').filter(Boolean);
  if (labels.length <= 1) return labels.join('.');
  if (ruZoneOf(labels)) return labels.slice(-Math.min(3, labels.length)).join('.');
  return getDomain(clean, { allowPrivateDomains: true }) ?? clean;
}

/** Бесплатная почта: по названию сервиса — первой метке основного домена. */
export function isPublicMailDomain(domain: string): boolean {
  return PUBLIC_MAIL_BRANDS.has(domain.split('.')[0] ?? '');
}

export type SenderKey = { kind: 'domain'; value: string } | { kind: 'address'; value: string };

/** Отправитель письма: основной домен, а у бесплатной почты — адрес. Без адреса — null. */
export function senderKey(email: string | null | undefined): SenderKey | null {
  const address = (email ?? '').trim().toLowerCase();
  const at = address.lastIndexOf('@');
  if (at <= 0 || at === address.length - 1) return null;
  const domain = registrableDomain(address.slice(at + 1));
  if (!domain) return null;
  return isPublicMailDomain(domain) ? { kind: 'address', value: address } : { kind: 'domain', value: domain };
}

/** Тот же ли это отправитель: домен — с любыми поддоменами, адрес — точно. */
export function senderMatches(key: SenderKey, email: string | null | undefined): boolean {
  const address = (email ?? '').trim().toLowerCase();
  if (key.kind === 'address') return address === key.value;
  const host = address.slice(address.lastIndexOf('@') + 1);
  return host === key.value || host.endsWith(`.${key.value}`);
}

/**
 * Условие SQL «адрес в колонке — этот отправитель». Значение — параметром
 * запроса (param — его номер вида $3), без LIKE: в домене бывает «_».
 */
export function senderMatchSql(key: SenderKey, column: string, param: string): string {
  if (key.kind === 'address') return `lower(btrim(${column})) = ${param}`;
  const host = `lower(split_part(btrim(${column}), '@', 2))`;
  return `(${host} = ${param} OR right(${host}, length(${param}) + 1) = '.' || ${param})`;
}
