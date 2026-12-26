// Категория письма: соцсеть, рассылка, уведомление сервиса или живая переписка.
//
// Разбирать почту руками, когда девять писем из десяти — это уведомления
// LinkedIn, отчёты Wix и маркетинговые рассылки, невозможно: живое письмо от
// клиента теряется среди них.
//
// Определяем по отправителю и служебным признакам, а НЕ по содержанию: адрес
// подделать сложнее, чем слова в тексте, и решение остаётся объяснимым — всегда
// можно сказать, почему письмо попало в свою полку.

import { pool, runWithAccount } from '../db.js';
import { accountId } from '../metamodel.js';

export type MailCategory = 'social' | 'newsletter' | 'service' | 'personal';

export const CATEGORY_LABELS: Record<MailCategory, string> = {
  social: 'Соцсети',
  newsletter: 'Рассылки',
  service: 'Уведомления',
  personal: 'Переписка',
};

/** Домены социальных сетей и профессиональных площадок. */
const SOCIAL_DOMAINS: readonly string[] = [
  'linkedin.com', 'facebook.com', 'facebookmail.com', 'instagram.com', 'twitter.com',
  'x.com', 'vk.com', 'vk.ru', 'ok.ru', 'telegram.org', 'youtube.com', 'tiktok.com',
  'pinterest.com', 'reddit.com', 'habr.com', 'medium.com',
];

/**
 * Отправители-роботы: за такими адресами нет человека, который прочитает ответ.
 * Это признак уведомления, но ещё не рассылки — разделяем ниже.
 */
// Локальная часть адреса разбирается на два класса роботов — маркетинговый
// (→ рассылки) и системный (→ уведомления). Слова ищем НЕ только в начале, а в
// любом месте: реальные адреса рассылок часто вида callcenter-noreply@,
// directumdigest@, где робот-слово стоит в середине.
//
// _ANY — распознаваемые подстроки, безопасные где угодно (маловероятны в именах
//        людей). _BOUND — короткие/общие слова, только как отдельный токен
//        (через границы . + _ -), иначе «post» поймало бы фамилию «postnikova».
const MARKETING_ANY = /(newsletter|digest|webinar|mailing|unsubscribe)/i;
const MARKETING_BOUND = /(^|[.+_-])(hello|news|promo|promos|marketing|forum|events?|subscribe|offers?|deals?|weekly|welcome)([.+_-]|$)/i;
const SYSTEM_ANY = /(no-?reply|donotreply|do-not-reply|mailer|postmaster)/i;
const SYSTEM_BOUND = /(^|[.+_-])(notifications?|notify|alerts?|bounce|automated|robot|bot|noc|webmaster|security|billing|invoice|receipt|support|service|account|updates?|team|info|admin|post|auto)([.+_-]|$)/i;

/** Слова, по которым письмо опознаётся как маркетинговая рассылка. */
/**
 * Корни слов подобраны узко.
 *
 * Широкий «подпис» ловил «Договор подписан», а «акци» — «Акционерное
 * соглашение»: деловые письма уезжали в рассылки, то есть терялись. Цена
 * ошибки здесь несимметрична, поэтому в спорных случаях письмо остаётся
 * перепиской.
 */
const NEWSLETTER_WORDS = /(рассылк|дайджест|новости недели|подписк|отпис|распродаж|скидк|вебинар|newsletter|digest|unsubscribe|promo|weekly|webinar)/i;

/**
 * Непрошеные предложения в теме: «Коммерческое предложение от promo.example.com»
 * и «the domain example.com is for sale».
 *
 * Было (жучок №216, 19.10.2026): такие письма шли в «Переписку» и из ящика
 * поддержки становились обращениями — по адресу (kp@s3.…, случайный адрес)
 * их не узнать. Узко нарочно: «КП» только со словом «от» и ДОМЕНОМ после
 * него — так подписывается рассыльщик, а не поставщик («КП от ООО …») и не
 * клиент, который КП просит; домен — только «на продажу».
 */
const UNSOLICITED_OFFER = /коммерческое предложение от\s+(?:[a-zа-яё0-9-]+\.)+[a-zа-яё]{2,}(?:\s|$)|\bdomain(?:\s+name)?\s+\S+\s+is\s+for\s+sale\b|(?:^|[\s:])домен\s+\S+\s+(?:продаётся|продается)/iu;

/** Служебные адреса аналитики и мониторинга — это отчёты, а не переписка. */
const SERVICE_WORDS = /(analytics|monitoring|billing|invoice|receipt|report|status|security|alert)/i;

/**
 * Поддомены-рассыльщики: news.statista.com, e.roseltorg.ru, emails.tinkoff.ru.
 * Компании выносят массовую почту на такие поддомены, а люди пишут с корневого
 * домена — поэтому первый лейбл поддомена надёжно отличает рассылку даже при
 * «человеческом» адресе (ozonbank@news.ozon.ru). Проверяем только при трёх и
 * более лейблах: корневые домены вроде news.ru не задеваются.
 */
const MAILING_SUBDOMAINS: ReadonlySet<string> = new Set([
  'news', 'newsletter', 'newsletters', 'email', 'emails', 'mailing', 'mailings',
  'promo', 'promos', 'marketing', 'digest', 'mailer', 'campaign', 'campaigns',
  'e', 'm', 'go', 'click', 'link', 'send', 'info', 'crm', 'notify', 'notification',
]);

export interface MailHeadersHint {
  /** Заголовок List-Unsubscribe — самый надёжный признак массовой рассылки. */
  listUnsubscribe?: boolean;
  /** Заголовок Precedence: bulk / list. */
  bulk?: boolean;
}

/**
 * Поставить полку письмам вручную.
 *
 * Отмечаем признаком «выбрал человек»: правила и разбор по отправителю такие
 * письма больше не трогают. Значение null снимает признак и возвращает письмо
 * под автоматический разбор.
 */
export async function setMessagesCategory(
  userId: number, ids: readonly number[], category: MailCategory | null
): Promise<number> {
  if (ids.length === 0) return 0;
  const acc = await accountId();
  return runWithAccount(acc, async () => {
    const res = await pool.query(
      `UPDATE email_messages m
          SET category = $3, category_manual = $4
        WHERE m.account_id = $1 AND m.id = ANY($2::bigint[])
          AND EXISTS (SELECT 1 FROM email_mailboxes b
                       WHERE b.id = m.mailbox_id AND b.account_id = $1 AND b.user_id = $5)`,
      [acc, [...ids], category, category != null, userId]
    );
    return res.rowCount ?? 0;
  });
}

function domainOf(email: string): string {
  const at = email.lastIndexOf('@');
  return at < 0 ? '' : email.slice(at + 1).trim().toLowerCase();
}

/** Совпадает ли домен с известным — включая поддомены вида mail.linkedin.com. */
function matchesDomain(domain: string, known: readonly string[]): boolean {
  return known.some((d) => domain === d || domain.endsWith(`.${d}`));
}

/**
 * Определить категорию письма.
 *
 * Порядок проверок важен: соцсеть определяется по домену раньше всего, потому
 * что LinkedIn шлёт и уведомления, и рассылки — человеку в обоих случаях нужна
 * полка «Соцсети», а не «Рассылки».
 */
export function classifyMail(
  fromEmail: string,
  subject: string,
  hints: MailHeadersHint = {},
): MailCategory {
  const email = (fromEmail ?? '').trim().toLowerCase();
  if (!email) return 'personal';

  const domain = domainOf(email);
  const local = email.slice(0, email.lastIndexOf('@'));
  const text = subject ?? '';

  if (matchesDomain(domain, SOCIAL_DOMAINS)) return 'social';

  const labels = domain.split('.');
  if (labels.length >= 3 && MAILING_SUBDOMAINS.has(labels[0] ?? '')) return 'newsletter';

  // Заголовок отписки ставят массовым письмам — по нему рассылка опознаётся
  // точнее, чем по любым словам в теме.
  if (hints.listUnsubscribe || hints.bulk) return 'newsletter';

  // Маркетинговый робот в адресе или слова рассылки в теме → «Рассылки».
  if (MARKETING_ANY.test(local) || MARKETING_BOUND.test(local)) return 'newsletter';
  if (NEWSLETTER_WORDS.test(text) || UNSOLICITED_OFFER.test(text)) return 'newsletter';

  // Системный робот (noreply/notification/alert/…) → «Уведомления».
  if (SYSTEM_ANY.test(local) || SYSTEM_BOUND.test(local)) return 'service';
  if (SERVICE_WORDS.test(`${domain} ${text}`)) return 'service';

  return 'personal';
}

/**
 * Новая полка письма при переразборе. Чистая функция.
 *
 * При приёме письмо попадает в «Рассылки» и по заголовкам List-Unsubscribe /
 * Precedence: bulk. При переразборе заголовков уже нет (их не храним), и
 * classifyMail по одному адресу и теме возвращал такую рассылку в
 * «Переписку». Поэтому без правила человека «Рассылки» не понижаем
 * (аудит почты 16.10.2026, M6).
 */
export function reclassifiedCategory(
  current: MailCategory | null, byRule: MailCategory | null, byHeuristics: MailCategory,
): MailCategory {
  if (byRule) return byRule;
  if (current === 'newsletter') return 'newsletter';
  return byHeuristics;
}

/**
 * Переразобрать полки входящих писем СВОИХ ящиков (кроме отмеченных вручную).
 *
 * Было (аудит почты 16.10.2026, M6): кнопка «Разобрать заново» у одного
 * человека переразмечала почту ВСЕХ сотрудников аккаунта (WHERE account_id).
 * Стало: только ящики userId.
 *
 * Два прохода:
 *   1) classifyMail по отправителю/теме — с новыми поддомен-маркерами;
 *   2) «массовость»: отправитель с тремя и более письмами в ящиках человека,
 *      которому в аккаунте ни разу не писали, — не переписка (страхует
 *      брендовые адреса без маркеров).
 * Первый контакт от незнакомца (1–2 письма) остаётся перепиской.
 */
export async function reclassifyAll(userId: number): Promise<{ scanned: number; changed: number; bulkDemoted: number }> {
  const { categoryByRules, listRulesForSync } = await import('./rules.js');
  const acc = await accountId();

  const rows = (await pool.query(
    `SELECT m.id, m.from_email AS "fromEmail", m.subject, m.category
       FROM email_messages m JOIN email_mailboxes b ON b.id = m.mailbox_id
      WHERE m.account_id = $1 AND b.user_id = $2
        AND m.direction = 'in' AND COALESCE(m.category_manual, false) = false`,
    [acc, userId]
  )).rows as Array<{ id: number; fromEmail: string; subject: string | null; category: MailCategory | null }>;

  const rules = await listRulesForSync(acc, userId);

  const byCategory = new Map<MailCategory, number[]>();
  for (const r of rows) {
    const next = reclassifiedCategory(
      r.category,
      categoryByRules(rules, r.fromEmail ?? '', r.subject ?? ''),
      classifyMail(r.fromEmail ?? '', r.subject ?? ''),
    );
    if (next !== r.category) byCategory.set(next, [...(byCategory.get(next) ?? []), r.id]);
  }
  let changed = 0;
  for (const [category, ids] of byCategory) {
    const res = await pool.query(
      `UPDATE email_messages SET category = $1
        WHERE id = ANY($2::bigint[])
          AND mailbox_id IN (SELECT id FROM email_mailboxes WHERE account_id = $3 AND user_id = $4)`,
      [category, ids, acc, userId]
    );
    changed += res.rowCount ?? 0;
  }

  const bulk = await pool.query(
    `UPDATE email_messages SET category = 'newsletter'
      WHERE account_id = $1 AND direction = 'in'
        AND mailbox_id IN (SELECT id FROM email_mailboxes WHERE account_id = $1 AND user_id = $2)
        AND COALESCE(category_manual, false) = false AND category = 'personal'
        AND NOT EXISTS (
          SELECT 1 FROM mail_rules r
          JOIN email_mailboxes b ON b.id = email_messages.mailbox_id AND b.user_id = r.user_id
          WHERE r.account_id = $1 AND r.category IS NOT NULL
            AND ((r.match_type = 'from_email' AND lower(email_messages.from_email) = lower(r.pattern))
              OR (r.match_type = 'from_domain' AND (
                lower(split_part(email_messages.from_email, '@', 2)) = lower(r.pattern)
                OR right(lower(split_part(email_messages.from_email, '@', 2)), length(r.pattern) + 1) = '.' || lower(r.pattern)))
              OR (r.match_type = 'subject' AND position(lower(r.pattern) in lower(email_messages.subject)) > 0))
        )
        AND lower(from_email) IN (
          SELECT lower(from_email) FROM email_messages
           WHERE account_id = $1 AND direction = 'in'
             AND mailbox_id IN (SELECT id FROM email_mailboxes WHERE account_id = $1 AND user_id = $2)
           GROUP BY 1 HAVING COUNT(*) >= 3
        )
        AND lower(from_email) NOT IN (
          SELECT DISTINCT lower(e.j->>'email')
            FROM email_messages m
            CROSS JOIN LATERAL jsonb_array_elements(m.to_addrs) AS e(j)
           WHERE m.account_id = $1 AND m.direction = 'out' AND e.j->>'email' IS NOT NULL
        )`,
    [acc, userId]
  );

  return { scanned: rows.length, changed, bulkDemoted: bulk.rowCount ?? 0 };
}
