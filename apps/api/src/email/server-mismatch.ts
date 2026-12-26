// Ящик читается не с того сервера, куда приходит почта.
//
// Так сломался приём user@example.com: домен перевели на Beget (MX — mx1.beget.com),
// а в ERP остался imap.yandex.ru. Подключение проходило, старый ящик отвечал
// «новых писем нет», и одиннадцать дней всё выглядело исправным. Догадаться
// можно было только вручную: посмотреть MX домена и сравнить с настройкой.
//
// Это умеет и машина. DNS знает, куда доставляется почта домена; настройка
// знает, откуда мы её читаем. Разошлись — значит ящик переехал, и человеку
// надо сказать об этом словами, а не оставлять гадать.
//
// Подсказка, а не запрет: бывают законные схемы, где приём и доставка живут в
// разных местах (пересылка, шлюз-фильтр). Поэтому мы не чиним ничего сами и не
// мешаем работать — только объясняем вероятную причину.

import { promises as dns } from 'node:dns';
import { log } from '../logger.js';

const lg = log('mail-dns');

/** Как часто перепроверяем MX: домены переезжают редко, DNS дёргать незачем. */
const TTL_MS = 60 * 60 * 1000;

/** DNS не ответил — переспрашиваем скоро, а не через час. */
const RETRY_MS = 5 * 60 * 1000;

/*
 * Сколько список ящиков готов ждать DNS. Обычный ответ — 73–136 мс (боевой,
 * 10.11.2026). Без предела 02.11.2026 список открывался 10 с: подсказка ждала,
 * пока сдастся резолвер, а вместе с ней ждала вся почта.
 */
const DNS_WAIT_MS = 1000;

// Свой резолвер с пределом: две попытки по 2 с, а не умолчания c-ares. Это
// предел самого вопроса к DNS — его дожидается фон и кэш; список ящиков ждёт
// только DNS_WAIT_MS. Одна потерянная датаграмма — ещё не сбой.
const resolver = new dns.Resolver({ timeout: 2000, tries: 2 });

const cache = new Map<string, { at: number; ttl: number; mx: string[] }>();

/** Вопросы к DNS в пути: второй запрос о том же домене ждёт первый, а не задаёт свой. */
const inflight = new Map<string, Promise<string[]>>();

/**
 * Регистрируемый домен хоста: «mx1.beget.com» → «beget.com»,
 * «imap.yandex.ru» → «yandex.ru».
 *
 * Считаем по двум последним меткам, а для доменов вида «co.uk», «com.ru» — по
 * трём: иначе «mail.example.co.uk» и «mx.other.co.uk» окажутся «одним
 * провайдером» и подсказка начнёт врать.
 */
export function registrableDomain(host: string): string {
  const parts = host.toLowerCase().replace(/\.$/, '').split('.').filter(Boolean);
  if (parts.length < 2) return parts.join('.');
  const twoLevel = new Set(['co', 'com', 'net', 'org', 'gov', 'edu', 'ac']);
  const last2 = parts.slice(-2);
  if (parts.length >= 3 && twoLevel.has(last2[0]!) && last2[1]!.length === 2) {
    return parts.slice(-3).join('.');
  }
  return last2.join('.');
}

/*
 * Один провайдер под разными именами.
 *
 * Сравнение «в лоб» ловит не только переезды: Microsoft принимает почту на
 * protection.outlook.com, а отдаёт по IMAP с outlook.office365.com — домены
 * разные, провайдер один. Ложная тревога здесь хуже молчания: после двух
 * неверных предупреждений перестают читать и верные.
 */
const PROVIDER_FAMILIES: ReadonlyArray<readonly string[]> = [
  ['outlook.com', 'office365.com', 'microsoft.com', 'hotmail.com', 'live.com'],
  ['google.com', 'gmail.com', 'googlemail.com'],
  ['yandex.ru', 'yandex.net', 'ya.ru'],
  ['mail.ru', 'vk.com'],
];

/** Один ли это провайдер: тот же домен или соседи по семейству. */
function sameProvider(a: string, b: string): boolean {
  if (a === b) return true;
  return PROVIDER_FAMILIES.some((family) => family.includes(a) && family.includes(b));
}

/**
 * Совпадает ли сервер приёма с тем, куда домен доставляет почту.
 *
 * Отдельная чистая функция, потому что вся тонкость — в сравнении доменов, а
 * не в походе к DNS: ошибка здесь даёт либо ложную тревогу на исправном ящике,
 * либо молчание на сломанном.
 */
export function mismatchOf(imapHost: string, mxHosts: readonly string[]): {
  mxDomain: string; suggestedImap: string;
} | null {
  if (mxHosts.length === 0) return null;
  const imapDomain = registrableDomain(imapHost);
  const mxDomains = mxHosts.map(registrableDomain);
  if (mxDomains.some((d) => sameProvider(d, imapDomain))) return null;

  // Самый приоритетный MX (список уже отсортирован вызывающим) — по нему и
  // подсказываем адрес: у почти всех провайдеров это imap.<их домен>.
  const mxDomain = mxDomains[0]!;
  return { mxDomain, suggestedImap: `imap.${mxDomain}` };
}

/** Спросить DNS и запомнить ответ. */
function lookupMx(domain: string): Promise<string[]> {
  const running = inflight.get(domain);
  if (running) return running;
  const job = resolver.resolveMx(domain)
    .then((records) => {
      const mx = [...records].sort((a, b) => a.priority - b.priority).map((r) => r.exchange);
      cache.set(domain, { at: Date.now(), ttl: TTL_MS, mx });
      return mx;
    })
    .catch((e: unknown) => {
      // DNS может молчать по тысяче причин; отсутствие ответа — не повод пугать
      // человека сообщением о переезде ящика и не повод забыть прежний ответ.
      lg.debug({ err: e, domain }, 'MX домена не разрешились');
      const mx = cache.get(domain)?.mx ?? [];
      cache.set(domain, { at: Date.now(), ttl: RETRY_MS, mx });
      return mx;
    })
    .finally(() => inflight.delete(domain));
  inflight.set(domain, job);
  return job;
}

/**
 * MX-записи домена, с кэшем. Пустой список — DNS не ответил или записей нет.
 *
 * Устаревший ответ отдаётся сразу, а свежий подтягивается в фоне: подсказка о
 * переезде не стоит того, чтобы ради неё ждала вся почта. DNS ждём только при
 * пустом кэше (после перезапуска API) и не дольше DNS_WAIT_MS — опоздавший
 * ответ достанется следующему запросу. Фоновой проверке (patient) спешить
 * некуда — она ждёт ответ DNS целиком.
 */
async function mxOf(domain: string, patient: boolean): Promise<string[]> {
  const hit = cache.get(domain);
  if (hit) {
    if (Date.now() - hit.at >= hit.ttl) void lookupMx(domain);
    return hit.mx;
  }
  if (patient) return lookupMx(domain);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const giveUp = new Promise<string[]>((resolve) => { timer = setTimeout(() => resolve([]), DNS_WAIT_MS); });
  try {
    return await Promise.race([lookupMx(domain), giveUp]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Подсказка для ящика: почта домена уходит не туда, откуда мы её читаем.
 * null — всё сходится, DNS промолчал или адрес нестандартный.
 *
 * patient — для фона (предупреждение владельцу о замолчавшем ящике): там
 * подсказка важнее скорости, и при пустом кэше ответ DNS дожидаемся целиком.
 */
export async function serverHintFor(
  email: string, imapHost: string, { patient = false }: { patient?: boolean } = {},
): Promise<string | null> {
  const domain = email.split('@')[1]?.trim().toLowerCase();
  if (!domain || !imapHost) return null;
  const mismatch = mismatchOf(imapHost, await mxOf(domain, patient));
  if (!mismatch) return null;
  return `Почта домена ${domain} доставляется на ${mismatch.mxDomain}, а читаем мы её с ${imapHost}. `
    + `Похоже, ящик переехал: укажите сервер ${mismatch.suggestedImap} и пароль от ящика.`;
}
