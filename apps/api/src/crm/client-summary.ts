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
import { AiUnavailableError, getAiProvider, stripReasoning } from '../ai/provider.js';
import { getContactHistory, type ContactHistoryAction } from '../contacts.js';
import { log } from '../logger.js';
import { getRecord, type Viewer } from '../records.js';
import {
  SUMMARY_SYSTEM, factsOnly, numberFacts, parseSummary, summaryPrompt,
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
async function businessFacts(contactId: number, viewer: Viewer): Promise<FactSource[]> {
  const overview = await companyOverview(contactId, viewer);
  const tickets = overview.records
    .filter((r) => r.open && (r.objectTypeKey === 'ticket' || r.objectTypeKey === 'deal' || r.objectTypeKey === 'contract'))
    .map((r): FactSource => ({
      kind: r.objectTypeKey === 'ticket' ? 'ticket' : 'record', recordId: r.id, messageId: null,
      title: r.title, date: r.updatedAt, text: [r.statusName, r.dueAt ? `срок ${r.dueAt.slice(0, 10)}` : ''].filter(Boolean).join(', '),
    }));
  const invoices = overview.invoices
    .filter((i) => i.amount != null && (i.paid ?? 0) < i.amount && !i.ownerClosed)
    .map((i): FactSource => ({
      kind: 'invoice', recordId: i.caseId ?? contactId, messageId: null, title: `Счёт ${i.number ?? ''}`.trim(), date: i.issuedAt ?? null,
      text: `не оплачен: ${i.amount! - (i.paid ?? 0)} ${i.currency ?? ''}${i.dueAt ? `, срок ${String(i.dueAt).slice(0, 10)}` : ''}`.trim(),
    }));
  return [...tickets, ...invoices];
}

export async function clientSummary(contactId: number, viewer: Viewer): Promise<ClientSummary> {
  if (!viewer.isStaff) throw fail(403, 'Сводка по клиенту доступна только сотрудникам');
  const client = await getRecord(contactId, viewer);
  if (!client || !['contact', 'counterparty'].includes(client.objectTypeKey)) throw fail(404, 'Контакт не найден');

  const history = await getContactHistory(contactId, viewer);
  const business = client.objectTypeKey === 'counterparty' ? await businessFacts(contactId, viewer) : [];
  const facts = numberFacts([...history.actions.flatMap(actionFact), ...business]);
  if (!facts.length) return factsOnly([], 'По этому клиенту ещё нет общения, обращений и счетов — сводить нечего.');

  let answer: string;
  try {
    // chat(), а не complete(): он сообщает о недоступности ошибкой, а не строкой-заглушкой.
    const result = await getAiProvider().chat({
      messages: [{ role: 'system', content: SUMMARY_SYSTEM }, { role: 'user', content: summaryPrompt(client.title, facts) }],
      maxTokens: SUMMARY_MAX_TOKENS, temperature: 0,
    });
    answer = stripReasoning(result.text ?? '');
  } catch (err) {
    if (!(err instanceof AiUnavailableError)) throw err;
    // В журнал — только вид сбоя: тело ответа шлюза может повторять текст писем.
    lg.warn({ kind: err.kind, contactId }, 'сводка по клиенту: ИИ недоступен');
    return factsOnly(facts, `${err.message} Ниже — последние события по клиенту без выводов.`);
  }
  const parsed = parseSummary(answer, facts);
  if (!parsed) return factsOnly(facts, 'ИИ не дал сводку со ссылками на источники. Ниже — последние события по клиенту без выводов.');
  return { ...parsed, facts, ai: true, note: null };
}
