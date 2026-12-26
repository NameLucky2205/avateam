/**
 * Окно сделки по макету v4: путь сделки, «Сейчас нужно» и лента — всё из фактов
 * ERP и 1С, без агентов и напоминаний. Здесь только расчёт; разметка — CaseWindow.vue.
 */
import { invoiceDueNote, isIssuedInvoice, isLegacyOnecInvoice, type WorkflowCaseDetail, type WorkflowInvoice } from '@avateam/shared';
import type { ContactHistory } from '../api';
import { currencyOf } from './home-model';
import { feedTable, type FeedTable } from './feed-text';

const DAY = 86_400_000;
const number = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to.slice(0, 10)}T00:00:00Z`) - Date.parse(`${from.slice(0, 10)}T00:00:00Z`)) / DAY);
/**
 * Дата документа — всегда с годом. Было «12.12»: через полгода не понять,
 * какой это декабрь (правило владельца 12.10.2026: без года — только сегодня).
 */
export const dm = (date: string | null | undefined) =>
  date ? `${date.slice(8, 10)}.${date.slice(5, 7)}.${date.slice(0, 4)}` : '—';

/** Время в ленте: сегодня — «14:32», любой другой день — «09.10.2026 14:32». */
export function feedTime(day: string, time: string | null, today: string): string {
  if (day === today) return time ?? '';
  return time ? `${dm(day)} ${time}` : dm(day);
}
/**
 * Срок счёта с пометкой, откуда он: «23.10.2026 (по договору: 5 раб. дн.)».
 * Явный «Оплата до» из 1С — просто дата (#60690).
 */
export function dueText(inv: Pick<WorkflowInvoice, 'dueAt' | 'dueSource' | 'dueDays'>): string {
  const note = invoiceDueNote(inv.dueSource, inv.dueDays);
  return note ? `${dm(inv.dueAt)} (${note})` : dm(inv.dueAt);
}
export function moneyText(value: number | null | undefined, currency: string | null = 'RUB'): string {
  if (value == null || !Number.isFinite(value)) return '—';
  const code = currencyOf(currency);
  return `${number.format(value)} ${code === 'RUB' ? '₽' : code}`;
}

/* ---------------- деньги ---------------- */

export interface InvoiceLine {
  inv: WorkflowInvoice;
  rest: number | null;
  /** Дней просрочки: больше нуля — срок прошёл, а остаток есть. */
  late: number;
  /** closed — этап карточки закрыт, а счёт не оплачен: сверка с 1С, как во входном экране. */
  state: 'written_off' | 'paid' | 'partial' | 'overdue' | 'wait' | 'closed' | 'unknown';
  /** closed потому, что счёт до 2023 года без договора ERP (isLegacyOnecInvoice), а не из-за закрытого договора. */
  legacy?: boolean;
}
/**
 * Выставленные счета: отменённые, пропавшие из 1С и черновики (в 1С не
 * проведены) клиенту не уходили. Черновик раньше считался долгом и «ждём»;
 * правило одно с сервером — isIssuedInvoice.
 * Счёт договора не в работе со сроком в прошлом — не просрочка, а «сверить с
 * 1С»: было «Просрочен 2816 дн» у договора 2019 г. в этапе «Завершён» (жучки
 * №110, №144). Правило то же, что во входном экране: признак договора счёта
 * приходит с сервера (ownerClosed) — у сделки так узнаются и связанные
 * договоры. Сделку саму по себе правило не трогает: «Успешно» — тоже
 * нерабочий этап, а деньги по ней ждут. Счёт со сроком впереди ждём.
 * Неоплаченный счёт клиента до 2023 года без договора ERP — тоже «сверить с
 * 1С» (решение владельца 21.10.2026): у своего договора карточки такого не
 * бывает, только среди счетов клиента по другим договорам.
 */
export function invoiceLines(detail: WorkflowCaseDetail, today: string, match: 'contract' | 'client' = 'contract'): InvoiceLine[] {
  const ownClosed = match === 'contract' && detail.record.kind === 'contract' && !detail.stageActive;
  return detail.invoices.filter(inv => inv.match === match && isIssuedInvoice(inv.state)).map(inv => {
    const rest = inv.amount == null || inv.paidAmount == null ? null : Math.max(0, inv.amount - inv.paidAmount - (inv.writtenOffAmount ?? 0));
    const open = rest == null || rest >= 0.5;
    const legacy = isLegacyOnecInvoice(inv);
    const closed = legacy || ((inv.ownerClosed ?? ownClosed) && (!inv.dueAt || inv.dueAt < today));
    if (closed && rest != null && open) return { inv, rest, late: 0, state: 'closed' as const, ...(legacy ? { legacy } : {}) };
    const late = inv.dueAt && open ? Math.max(0, daysBetween(inv.dueAt, today)) : 0;
    const state: InvoiceLine['state'] = rest == null ? (late > 0 ? 'overdue' : 'unknown')
      : rest < 0.5 ? ((inv.writtenOffAmount ?? 0) > 0 && (inv.amount ?? 0) - (inv.paidAmount ?? 0) >= 0.5 ? 'written_off' : 'paid') : late > 0 ? 'overdue' : (inv.paidAmount ?? 0) >= 0.5 ? 'partial' : 'wait';
    return { inv, rest, late, state };
  }).sort((a, b) => (a.inv.dueAt ?? a.inv.issuedAt ?? '').localeCompare(b.inv.dueAt ?? b.inv.issuedAt ?? ''));
}
/**
 * «Клиент должен по другим договорам»: неоплаченные счета клиента, кроме
 * «сверить с 1С» — по закрытым договорам (closed) и до 2023 года без договора
 * ERP (legacy): их суммы отдельно, как во входном экране.
 */
export function clientLines(detail: WorkflowCaseDetail, today: string) {
  const lines = invoiceLines(detail, today, 'client');
  const amounts = new Map<string, { currency: string; debt: number; closed: number; legacy: number }>();
  for (const line of lines) {
    if (line.rest == null || line.rest < 0.5) continue;
    const currency = currencyOf(line.inv.currency);
    const part = amounts.get(currency) ?? { currency, debt: 0, closed: 0, legacy: 0 };
    if (line.state !== 'closed') part.debt += line.rest;
    else if (line.legacy) part.legacy += line.rest;
    else part.closed += line.rest;
    amounts.set(currency, part);
  }
  const own = amounts.get(currencyOf(detail.record.currency));
  return { open: lines.filter(line => line.state !== 'paid' && line.state !== 'written_off' && line.state !== 'closed'),
    amounts: [...amounts.values()], closed: own?.closed ?? 0, legacy: own?.legacy ?? 0 };
}
/** Черновики счетов по договору: в 1С уже есть, но не проведены — показываем отдельно, не в долге. */
export function draftInvoices(detail: WorkflowCaseDetail): WorkflowInvoice[] {
  return detail.invoices.filter(inv => inv.match === 'contract' && inv.state === 'draft');
}
/** closed — не оплачено по счетам закрытой карточки: не «ждём», а сверка с 1С. */
interface InvoiceAmounts { invoiced: number; paid: number; overdue: number; waiting: number; closed: number }
export interface MoneySummary extends InvoiceAmounts {
  plan: number | null;
  notInvoiced: number;
  currencies?: Array<InvoiceAmounts & { currency: string }>;
}
function invoiceAmounts(lines: InvoiceLine[]): InvoiceAmounts {
  const invoiced = lines.reduce((sum, line) => sum + (line.inv.amount ?? 0), 0);
  const paid = lines.reduce((sum, line) => sum + (line.inv.paidAmount ?? 0), 0);
  const restOf = (states: Array<InvoiceLine['state']>, keep: boolean) => lines.filter(line => states.includes(line.state) === keep)
    .reduce((sum, line) => sum + (line.rest ?? 0), 0);
  return { invoiced, paid, overdue: restOf(['overdue'], true), waiting: restOf(['overdue', 'closed'], false), closed: restOf(['closed'], true) };
}

export function moneySummary(detail: WorkflowCaseDetail, lines: InvoiceLine[]): MoneySummary {
  const groups = new Map<string, InvoiceLine[]>();
  for (const line of lines) {
    const currency = currencyOf(line.inv.currency);
    const group = groups.get(currency) ?? [];
    group.push(line);
    groups.set(currency, group);
  }
  const plan = detail.record.amount;
  const code = currencyOf(detail.record.currency);
  const own = invoiceAmounts(groups.get(code) ?? []);
  if ([...groups.keys()].some(currency => currency !== code)) {
    return { plan, ...own, notInvoiced: 0,
      currencies: [...groups].map(([currency, group]) => ({ currency, ...invoiceAmounts(group) })) };
  }
  return { plan, ...own, notInvoiced: plan != null && plan - own.invoiced >= 0.5 ? plan - own.invoiced : 0 };
}

export function paymentLabel(sum: MoneySummary, currency: string): string {
  return (sum.currencies ?? [{ ...sum, currency }])
    .map(part => `${moneyText(part.paid, part.currency)} из ${moneyText(part.invoiced, part.currency)}`).join(' · ');
}

/* ---------------- путь сделки ---------------- */

export type PointState = 'ok' | 'warn' | 'wait' | 'todo';
export interface PathPoint { key: string; name: string; state: PointState; status: string; source: string }

export function casePath(detail: WorkflowCaseDetail, today: string): PathPoint[] {
  const lines = invoiceLines(detail, today);
  const money = moneySummary(detail, lines);
  const parts = money.currencies ?? [{ ...money, currency: detail.record.currency }];
  const debtLabel = (pick: (part: InvoiceAmounts) => number) => parts.filter(part => pick(part) >= 0.5)
    .map(part => moneyText(pick(part), part.currency)).join(' · ') || 'сумма не указана';
  const docs = [...detail.documents].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const terms = detail.workflow;
  const points: PathPoint[] = [];

  // Договор: сформированный документ, договор в 1С (по нему пришли счета) или связанная карточка договора.
  if (docs[0]) points.push({ key: 'contract', name: 'Договор', state: 'ok', status: `Сформирован ${dm(docs[0].createdAt)}`, source: 'ERP' });
  else if (lines.length) points.push({ key: 'contract', name: 'Договор', state: 'ok', status: 'Найден в 1С', source: '1С' });
  else if (detail.record.kind === 'contract' || detail.contracts.length) {
    points.push({ key: 'contract', name: 'Договор', state: 'ok', status: detail.contracts[0] ? `Карточка #${detail.contracts[0].id}` : 'Карточка договора', source: 'ERP' });
  } else points.push({ key: 'contract', name: 'Договор', state: 'todo', status: 'Не сформирован', source: 'ERP' });

  // Счёт: из 1С по договору карточки.
  const last = lines.reduce<InvoiceLine | null>((max, line) => !max || (line.inv.issuedAt ?? '') > (max.inv.issuedAt ?? '') ? line : max, null);
  if (!last) points.push({ key: 'invoice', name: 'Счёт', state: 'todo', status: 'Счёта нет', source: '1С' });
  else points.push({ key: 'invoice', name: lines.length > 1 ? 'Счета' : 'Счёт', state: 'ok',
    status: lines.length > 1 ? `${lines.length} шт., последний ${dm(last.inv.issuedAt)}` : `№ ${last.inv.number || '—'} от ${dm(last.inv.issuedAt)}`, source: '1С' });

  // Оплата: сколько получено из выставленного, просрочка — по самому старому сроку.
  const worst = lines.filter(line => line.state === 'overdue').sort((a, b) => b.late - a.late)[0];
  const lastPayment = [...detail.payments].sort((a, b) => (b.paidAt ?? '').localeCompare(a.paidAt ?? ''))[0];
  if (!lines.length) points.push({ key: 'pay', name: 'Оплата', state: 'todo', status: '—', source: '1С' });
  else if (!worst && parts.some(part => part.closed >= 0.5)) {
    // Просрочка своего счёта важнее: сверку с 1С по закрытому договору показываем, когда её нет.
    points.push({ key: 'pay', name: 'Оплата', state: 'warn', status: `Договор не в работе, не оплачено ${debtLabel(part => part.closed)} — сверьте с 1С`, source: '1С' });
  } else if (worst) points.push({ key: 'pay', name: 'Оплата', state: 'warn', status: `Просрочка ${worst.late} дн, ждём ${debtLabel(part => part.overdue + part.waiting)}`, source: '1С' });
  else if (lines.every(line => line.state === 'paid' || line.state === 'written_off') && lines.some(line => line.state === 'written_off')) {
    points.push({ key: 'pay', name: 'Оплата', state: 'warn', status: 'Остаток закрыт списанием в ERP; оплаты 1С сохранены отдельно', source: 'ERP' });
  }
  else if (lines.every(line => line.state === 'paid')) {
    points.push({ key: 'pay', name: 'Оплата', state: 'ok', status: lastPayment?.paidAt ? `Получена ${dm(lastPayment.paidAt)}` : 'Получена', source: '1С' });
  } else {
    const next = lines.filter(line => line.state !== 'paid' && line.state !== 'written_off' && line.inv.dueAt).sort((a, b) => a.inv.dueAt!.localeCompare(b.inv.dueAt!))[0];
    points.push({ key: 'pay', name: 'Оплата', state: 'wait',
      status: parts.some(part => part.paid >= 0.5) ? `Получено ${paymentLabel(money, detail.record.currency)}` : next ? `Ждём до ${dm(next.inv.dueAt)}` : 'Ждём', source: '1С' });
  }

  // Исполнение: дата из условий сделки.
  if (terms.actualCompletedAt) points.push({ key: 'done', name: 'Исполнение', state: 'ok', status: `Выполнено ${dm(terms.actualCompletedAt)}`, source: 'ERP' });
  else if (terms.plannedDueAt && terms.plannedDueAt < today) points.push({ key: 'done', name: 'Исполнение', state: 'warn', status: `План ${dm(terms.plannedDueAt)} прошёл`, source: 'ERP' });
  else points.push({ key: 'done', name: 'Исполнение', state: 'todo', status: terms.plannedDueAt ? `План ${dm(terms.plannedDueAt)}` : 'Срок не указан', source: 'ERP' });

  points.push(detail.stageActive
    ? { key: 'closed', name: 'Закрыта', state: 'todo', status: detail.record.stageName ? `Сейчас: ${detail.record.stageName}` : 'Этап не выбран', source: 'ERP' }
    : { key: 'closed', name: 'Закрыта', state: 'ok', status: detail.record.stageName ?? 'Закрыта', source: 'ERP' });
  return points;
}

/* ---------------- сейчас нужно ---------------- */

/** templates — в конструктор шаблонов документов (настройки платформы). */
export type NowAction = 'compose' | 'money' | 'docs' | 'edit' | 'card' | 'templates';
export interface NowItem {
  key: string; tone: 'need' | 'watch'; title: string; pill: string; pillTone: 'bad' | 'warn' | 'pri';
  why: string; actions: Array<{ label: string; act: NowAction; primary?: boolean; draft?: string }>;
}

/** Счёта по договору нет. Если в 1С лежит черновик — просим провести его, а не заводить второй счёт. */
function invoiceItem(detail: WorkflowCaseDetail, client: string): NowItem {
  const sum = moneyText(detail.record.amount, detail.record.currency);
  const actions: NowItem['actions'] = [{ label: 'Открыть «Деньги»', act: 'money', primary: true }];
  const drafts = draftInvoices(detail);
  if (drafts.length) {
    const numbers = drafts.map(inv => `№ ${inv.number || '—'}`).join(', ');
    const why = drafts.length > 1
      ? `счета ${numbers} в 1С остались черновиками: клиенту они не выставлены и в долг не считаются. Проведите их в 1С — после загрузки они появятся здесь.`
      : `счёт ${numbers} в 1С остался черновиком: клиенту он не выставлен и в долг не считается. Проведите его в 1С — после загрузки он появится здесь.`;
    return { key: 'invoice', tone: 'need', title: 'Провести счёт в 1С', pill: 'черновик', pillTone: 'warn', why: `Сумма сделки ${sum}, а ${why}`, actions };
  }
  return { key: 'invoice', tone: 'need', title: 'Выставить счёт', pill: 'счёта нет', pillTone: 'warn',
    why: `Сумма сделки ${sum}, а счетов по договору в 1С нет. Счёт выставляется в 1С и появится здесь после загрузки; договор связывается по номеру и ИНН ${client === 'клиент' ? 'клиента' : `«${client}»`}.`,
    actions };
}

/**
 * Договор по шаблону. Подсказка вела в «Документы» и тогда, когда шаблонов нет:
 * там человека встречал пустой список. Теперь её видит тот, кому есть из чего
 * собрать договор, а тому, кто вправе править шаблоны, предлагаем добавить шаблон.
 */
function docsItem(detail: WorkflowCaseDetail): NowItem | null {
  const caps = detail.capabilities;
  if (detail.documents.length || !caps.canGenerate || !detail.party) return null;
  if (caps.templates > 0) {
    return { key: 'docs', tone: 'watch', title: 'Сформировать договор по шаблону', pill: 'документов нет', pillTone: 'pri',
      why: 'Документ соберётся из условий сделки и реквизитов клиента, версия сохранится в «Документах».',
      actions: [{ label: 'Открыть «Документы»', act: 'docs', primary: true }] };
  }
  if (!caps.canEditTemplates) return null;
  return { key: 'docs', tone: 'watch', title: 'Добавить шаблон договора', pill: 'шаблонов нет', pillTone: 'pri',
    why: `Договор собирается из шаблона, а для ${detail.record.kind === 'deal' ? 'сделок' : 'договоров'} нет ни одного действующего. Добавьте его в настройках — после этого договор сформируется прямо отсюда.`,
    actions: [{ label: 'Открыть шаблоны', act: 'templates', primary: true }] };
}

/**
 * Сверка экземпляра клиента. Договор сформирован, а подписанный клиентом
 * экземпляр не сверяли — правки клиента (сумма, сроки, реквизиты) проходят
 * незамеченными. Последняя сверка нашла отличия — их нужно разобрать.
 */
function compareItem(detail: WorkflowCaseDetail): NowItem | null {
  if (!detail.documents.length || !detail.capabilities.canEdit) return null;
  const latestDocument = detail.documents.reduce((max, doc) => (doc.createdAt > max ? doc.createdAt : max), '');
  const compared = detail.events
    .filter(event => event.payload?.kind === 'document_compared' && event.createdAt >= latestDocument)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  const actions: NowItem['actions'] = [{ label: 'Открыть «Документы»', act: 'docs', primary: true }];
  if (!compared) {
    return { key: 'compare', tone: 'watch', title: 'Сверить экземпляр клиента', pill: 'не сверен', pillTone: 'pri',
      why: 'Договор сформирован. Когда клиент пришлёт подписанный экземпляр, загрузите его в «Документах» — сверка покажет, что он поменял.',
      actions };
  }
  if (compared.payload.verdict !== 'differs') return null;
  const summary = typeof compared.payload.summary === 'string' ? ` ${compared.payload.summary}` : '';
  return { key: 'compare', tone: 'need', title: 'Экземпляр клиента отличается', pill: 'есть правки', pillTone: 'warn',
    why: `Последняя сверка нашла отличия от нашего договора.${summary} Примите правки или согласуйте с клиентом.`, actions };
}

export function nowItems(detail: WorkflowCaseDetail, today: string): NowItem[] {
  const items: NowItem[] = [];
  const lines = invoiceLines(detail, today);
  const terms = detail.workflow;
  const client = detail.party?.title ?? 'клиент';
  if (!detail.stageActive) return items;
  if (!detail.party) items.push({ key: 'party', tone: 'need', title: 'Выбрать контрагента', pill: 'нужно ваше решение', pillTone: 'warn',
    why: 'Без контрагента сделку не связать со счетами и оплатами из 1С, а документам не подставятся реквизиты.',
    actions: [{ label: 'Открыть карточку', act: 'card', primary: true }] });
  for (const line of lines.filter(item => item.state === 'overdue').sort((a, b) => b.late - a.late)) {
    const paid = line.inv.paidAmount ?? 0;
    items.push({ key: `late-${line.inv.id}`, tone: 'need', title: `Получить оплату по счёту № ${line.inv.number || '—'}`, pill: `просрочка ${line.late} дн`, pillTone: 'bad',
      why: `Срок был ${dueText(line.inv)}, ждём ${moneyText(line.rest, line.inv.currency)}${paid >= 0.5 ? `, получено ${moneyText(paid, line.inv.currency)}` : ', оплат по счёту в 1С нет'}.`,
      actions: [
        { label: 'Написать клиенту', act: 'compose', primary: true,
          draft: `Добрый день! Напоминаем, что ${dm(line.inv.dueAt)} прошёл срок оплаты по счёту № ${line.inv.number || '—'} на ${moneyText(line.rest, line.inv.currency)}. Если платёж уже ушёл, пришлите, пожалуйста, номер платёжки.` },
        { label: 'Счёт в «Деньгах»', act: 'money' },
      ] });
  }
  for (const line of lines.filter(item => (item.state === 'wait' || item.state === 'partial') && item.inv.dueAt && daysBetween(today, item.inv.dueAt) <= 3)) {
    const days = daysBetween(today, line.inv.dueAt!);
    const note = invoiceDueNote(line.inv.dueSource, line.inv.dueDays);
    items.push({ key: `soon-${line.inv.id}`, tone: 'watch', title: `Срок оплаты счёта № ${line.inv.number || '—'}: ${days === 0 ? 'сегодня' : dm(line.inv.dueAt)}`,
      pill: days === 0 ? 'сегодня' : `через ${days} дн`, pillTone: 'warn',
      why: `Ждём ${moneyText(line.rest, line.inv.currency)}${note ? `, срок ${note}` : ''}. Оплата появится здесь после загрузки из 1С.`,
      actions: [{ label: 'Напомнить клиенту', act: 'compose', primary: true,
        draft: `Добрый день! Напоминаем, что ${dm(line.inv.dueAt)} срок оплаты по счёту № ${line.inv.number || '—'} на ${moneyText(line.rest, line.inv.currency)}.` }] });
  }
  if (!lines.length && detail.record.amount != null && detail.party) items.push(invoiceItem(detail, client));
  if (!terms.actualCompletedAt && terms.plannedDueAt && terms.plannedDueAt < today) items.push({ key: 'plan', tone: 'need', title: 'Отметить исполнение или перенести срок',
    pill: `план прошёл ${daysBetween(terms.plannedDueAt, today)} дн назад`, pillTone: 'warn',
    why: `Плановый срок ${dm(terms.plannedDueAt)}. Если работа сдана, укажите фактическую дату — путь сделки станет зелёным.`,
    actions: [{ label: 'Изменить условия', act: 'edit', primary: true }] });
  const docs = docsItem(detail) ?? compareItem(detail);
  return docs ? [...items, docs] : items;
}

/* ---------------- лента ---------------- */

export type FeedKind = 'chat' | 'docs' | 'money' | 'change';
export interface FeedItem {
  id: string; at: string; day: string; kind: FeedKind; who: string; badge: string | null; time: string | null;
  text: string; sub?: string; tone: 'in' | 'out' | 'note' | 'sys';
  /** Таблица, если текст — вставленный из письма счёт или спецификация. */
  table?: FeedTable;
}
const CHANGED: Record<string, string> = {
  amount: 'сумма', currency: 'валюта', contactId: 'контакт', notes: 'заметки', paymentTerms: 'условия оплаты',
  plannedDueAt: 'плановый срок', actualCompletedAt: 'дата исполнения', stage: 'этап', stageComment: 'комментарий к этапу',
};
const CHANNEL: Record<string, string> = { email: '@', mail: '@', telegram: 'TG', whatsapp: 'WA', phone: 'тел', call: 'тел', max: 'MAX' };
/** Текст без разметки; переносы строк сохраняются, лишние пробелы схлопываются. */
const strip = (text: string | null | undefined) => (text ?? '').replace(/\r\n?/g, '\n').replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>/gi, '\n').replace(/<[^>]+>/g, ' ')
  .replace(/[ \t\u00a0]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
const tableOf = (text: string | null | undefined): { table?: FeedTable } => { const table = feedTable(text); return table ? { table } : {}; };

/** clock переводит время события в часы и дату в часовом поясе пользователя. */
export function caseFeed(detail: WorkflowCaseDetail, history: ContactHistory | null, clock: { time: (iso: string) => string; day: (iso: string) => string }): FeedItem[] {
  const items: FeedItem[] = [];
  const stageName = (key: unknown) => detail.stages.find(stage => stage.key === key)?.name ?? (typeof key === 'string' ? key : '—');
  const seen = new Set<number>();
  for (const event of detail.events) {
    seen.add(event.id);
    const base = { id: `e${event.id}`, at: event.createdAt, day: clock.day(event.createdAt), who: event.author ?? 'ERP', time: clock.time(event.createdAt) };
    if (event.type === 'status_change') {
      items.push({ ...base, kind: 'change', badge: null, tone: 'sys', text: `Этап: ${stageName(event.payload.fromKey)} → ${stageName(event.payload.toKey)}` });
    } else if (event.type === 'system' && event.payload.kind === 'document_workflow_updated') {
      const changed = Array.isArray(event.payload.changed) ? (event.payload.changed as string[]).map(key => CHANGED[key] ?? key) : [];
      items.push({ ...base, kind: 'change', badge: null, tone: 'sys', text: changed.length ? `Изменены условия: ${changed.join(', ')}` : 'Изменены условия сделки' });
    } else if (event.type === 'comment') {
      if (strip(event.text)) items.push({ ...base, kind: 'chat', badge: null, tone: 'note', text: strip(event.text), sub: 'заметка для своих', ...tableOf(event.text) });
    } else if (event.channel || event.type === 'email') {
      items.push({ ...base, kind: 'chat', badge: CHANNEL[event.channel ?? 'email'] ?? event.channel, tone: event.direction === 'in' ? 'in' : 'out',
        text: strip(event.text) || 'Без текста', sub: typeof event.payload.subject === 'string' ? event.payload.subject : undefined, ...tableOf(event.text) });
    } else if (strip(event.text)) {
      items.push({ ...base, kind: 'change', badge: null, tone: 'sys', text: strip(event.text) });
    }
  }
  // Письмо, записанное в ленту дела (GitLab #127), приходит и из переписки
  // клиента — по номеру письма: второй раз его не показываем.
  const mailInFeed = new Set(detail.events.map(event => Number(event.payload.messageId)).filter(Number.isFinite));
  for (const action of history?.actions ?? []) {
    if (!action.channel || (action.recordId === detail.record.id && seen.has(action.id))) continue;
    if (action.messageId != null && mailInFeed.has(action.messageId)) continue;
    items.push({ id: `h${action.id}`, at: action.createdAt, day: clock.day(action.createdAt), kind: 'chat', who: action.direction === 'in' ? 'Клиент' : 'Мы', badge: CHANNEL[action.channel] ?? action.channel,
      time: clock.time(action.createdAt), tone: action.direction === 'in' ? 'in' : 'out', text: strip(action.text) || 'Без текста', sub: action.subject || undefined, ...tableOf(action.text) });
  }
  for (const doc of detail.documents) {
    items.push({ id: `d${doc.id}`, at: doc.createdAt, day: clock.day(doc.createdAt), kind: 'docs', who: 'ERP', badge: null, time: clock.time(doc.createdAt), tone: 'sys',
      text: `Сформирован документ «${doc.name}»`, sub: doc.isCurrent ? 'актуальная версия' : 'условия с тех пор менялись' });
  }
  for (const inv of detail.invoices.filter(item => item.match === 'contract' && item.issuedAt && isIssuedInvoice(item.state))) {
    items.push({ id: `i${inv.id}`, at: `${inv.issuedAt}T00:00:00`, day: inv.issuedAt!, kind: 'money', who: '1С', badge: null, time: null, tone: 'sys',
      text: `Счёт № ${inv.number || '—'} на ${moneyText(inv.amount, inv.currency)}${inv.dueAt ? `, оплатить до ${dueText(inv)}` : ''}` });
  }
  // Нулевые строки поступлений 1С (сторно, пустые выписки) в ленту не попадают.
  for (const pay of detail.payments.filter(item => item.paidAt && (item.amount == null || Math.abs(item.amount) >= 0.5))) {
    items.push({ id: `p${pay.id}`, at: `${pay.paidAt}T00:00:00`, day: pay.paidAt!, kind: 'money', who: '1С', badge: null, time: null, tone: 'in',
      text: `Поступила оплата ${moneyText(pay.amount, pay.currency)}${pay.invoiceNumber ? ` по счёту № ${pay.invoiceNumber}` : ''}`, sub: pay.number ? `п/п № ${pay.number}` : undefined });
  }
  // Порядок по дню, внутри дня по времени: у счетов и оплат из 1С времени нет, они идут первыми в своём дне.
  return items.sort((a, b) => a.day.localeCompare(b.day) || a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
}

const WEEKDAYS = ['воскресенье', 'понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота'];
const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
/** «сегодня, 10 октября»; любой другой день — с годом: «пятница, 2 октября 2026». */
export function dayLabel(date: string, today: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  const diff = daysBetween(date, today);
  const tail = `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}${diff === 0 ? '' : ` ${date.slice(0, 4)}`}`;
  return `${diff === 0 ? 'сегодня' : diff === 1 ? 'вчера' : WEEKDAYS[d.getUTCDay()]}, ${tail}`;
}
