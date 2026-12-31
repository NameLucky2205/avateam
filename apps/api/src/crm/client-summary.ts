/**
 * Сводка по клиенту перед звонком или встречей (GitLab #294).
 *
 * Факты берутся из того же, что сотрудник видит в карточке: лента общения
 * (contacts.ts — с его правами на записи и ящики), открытые обращения и
 * неоплаченные счета (company-overview.ts). Отдельного «всевидящего» чтения
 * здесь нет: чего нет в карточке у сотрудника, того нет и в сводке.
 *
 * Сводка никуда не сохраняется — ни в ленту, ни в запись: это подсказка
 * человеку, а не событие.
 */
import { intlLocale, isLegacyOnecInvoice, remainingReceivable, t } from '@avateam/shared';
import { AiUnavailableError, stripReasoning } from '../ai/provider.js';
import { resolveAiProvider } from '../ai/providers-registry.js';
import { getContactHistory, type ContactHistoryAction } from '../contacts.js';
import { log } from '../logger.js';
import { getRecord, type Viewer } from '../records.js';
import { datesTimeZone } from '../user-timezone.js';
import {
  SUMMARY_SYSTEM, factsOnly, formatSummaryDate, numberFacts, parseSummary, summaryPrompt,
  type ClientSummary, type FactKind, type FactSource,
} from './client-summary-rules.js';
import { companyOverview } from './company-overview.js';

const lg = log('client-summary');
const fail = (status: number, message: string): Error => Object.assign(new Error(message), { status });
const SUMMARY_MAX_TOKENS = 900;

function kindOf(action: ContactHistoryAction): FactKind | null {
  if (action.messageId != null) return 'mail';
  if (action.type === 'call') return 'call';
  if (action.type === 'message') return 'message';
  // Комментарий — только содержательный: служебные события сводку засоряют.
  return action.type === 'comment' && action.text?.trim() ? 'comment' : null;
}

function actionFact(action: ContactHistoryAction): FactSource[] {
  const kind = kindOf(action);
  if (!kind) return [];
  return [{
    kind, recordId: action.recordId, messageId: action.messageId ?? null, mine: action.mine,
    title: action.subject || action.recordTitle, date: action.createdAt, text: action.text,
    // Кто говорит — отдельным полем, а не приставкой к тексту: клиент не сможет
    // написать в письме «мы: обещали…» и выдать это за нашу реплику.
    direction: action.direction,
  }];
}

/** Открытые обращения и неоплаченные счета — только у контрагента: у человека их нет. */
async function businessFacts(contactId: number, viewer: Viewer, timeZone: string): Promise<FactSource[]> {
  const overview = await companyOverview(contactId, viewer);
  const tickets = overview.records
    .filter((r) => r.open && (r.objectTypeKey === 'ticket' || r.objectTypeKey === 'deal' || r.objectTypeKey === 'contract'))
    .map((r): FactSource => {
      const due = formatSummaryDate(r.dueAt, timeZone);
      return {
        kind: r.objectTypeKey === 'ticket' ? 'ticket' : 'record', recordId: r.id, messageId: null,
        title: r.title, date: r.updatedAt, text: [r.statusName, due ? t('срок {v0}', { v0: due }) : ''].filter(Boolean).join(', '),
      };
    });
  const invoices: FactSource[] = [];
  for (const i of overview.invoices) {
    if (i.ownerClosed || isLegacyOnecInvoice(i)) continue;
    const remaining = remainingReceivable(i.amount, i.paid, i.writtenOffAmount);
    if (remaining == null || remaining < 0.5) continue;
    const formatted = remaining.toLocaleString(intlLocale(), { maximumFractionDigits: 2 });
    const amountPart = [formatted, i.currency ?? ''].filter(Boolean).join(' ');
    const due = formatSummaryDate(i.dueAt == null ? null : String(i.dueAt), timeZone);
    invoices.push({
      kind: 'invoice',
      recordId: i.caseId ?? contactId,
      messageId: null,
      title: i.number ? t('Счёт {v0}', { v0: i.number }) : t('Счёт'),
      date: i.issuedAt ?? null,
      text: due
        ? t('не оплачен: {v0}, срок {v1}', { v0: amountPart, v1: due })
        : t('не оплачен: {v0}', { v0: amountPart }),
    });
  }
  return [...tickets, ...invoices];
}

export async function clientSummary(contactId: number, viewer: Viewer): Promise<ClientSummary> {
  if (!viewer.isStaff) throw fail(403, t('Сводка по клиенту доступна только сотрудникам'));
  const client = await getRecord(contactId, viewer);
  if (!client || !['contact', 'counterparty'].includes(client.objectTypeKey)) throw fail(404, t('Контакт не найден'));

  const timeZone = await datesTimeZone(viewer.userId);
  const history = await getContactHistory(contactId, viewer);
  const business = client.objectTypeKey === 'counterparty' ? await businessFacts(contactId, viewer, timeZone) : [];
  const facts = numberFacts([...history.actions.flatMap(actionFact), ...business]);
  if (!facts.length) return factsOnly([], t('По этому клиенту ещё нет общения, обращений и счетов — сводить нечего.'));

  let answer: string;
  try {
    // chat(), а не complete(): он сообщает о недоступности ошибкой, а не строкой-заглушкой.
    const result = await (await resolveAiProvider()).chat({
      messages: [{ role: 'system', content: SUMMARY_SYSTEM }, { role: 'user', content: summaryPrompt(client.title, facts, timeZone) }],
      maxTokens: SUMMARY_MAX_TOKENS, temperature: 0,
    });
    answer = stripReasoning(result.text ?? '');
  } catch (err) {
    if (!(err instanceof AiUnavailableError)) throw err;
    // В журнал — только вид сбоя: тело ответа шлюза может повторять текст писем.
    lg.warn({ kind: err.kind, contactId }, 'сводка по клиенту: ИИ недоступен');
    return factsOnly(facts, t('{v0} Ниже — последние события по клиенту без выводов.', { v0: err.message }));
  }
  const parsed = parseSummary(answer, facts);
  if (!parsed) return factsOnly(facts, t('ИИ не дал сводку со ссылками на источники. Ниже — последние события по клиенту без выводов.'));
  return { ...parsed, facts, ai: true, note: null };
}
