/**
 * Окно сделки по макету v4: путь сделки, «Сейчас нужно» и лента — всё из фактов
 * ERP и 1С, без агентов и напоминаний. Здесь только расчёт; разметка — CaseWindow.vue.
 */
import { invoiceDueNote, isIssuedInvoice, isLegacyOnecInvoice, type WorkflowCaseDetail, type WorkflowInvoice } from '@avateam/shared';
import type { ContactHistory } from '../api';
import { currencyOf } from './home-model';
import { feedTable, type FeedTable } from './feed-text';
import { formatNumber, i18n, t } from '@/i18n';

const DAY = 86_400_000;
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
  return `${formatNumber(value, { maximumFractionDigits: 2 })} ${code === 'RUB' ? '₽' : t(code)}`;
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
    .map(part => t('{v0} из {v1}', { v0: moneyText(part.paid, part.currency), v1: moneyText(part.invoiced, part.currency) })).join(' · ');
}

/* ---------------- путь сделки ---------------- */

export type PointState = 'ok' | 'warn' | 'wait' | 'todo';
export interface PathPoint { key: string; name: string; state: PointState; status: string; source: string }

export function casePath(detail: WorkflowCaseDetail, today: string): PathPoint[] {
  const lines = invoiceLines(detail, today);
  const money = moneySummary(detail, lines);
  const parts = money.currencies ?? [{ ...money, currency: detail.record.currency }];
  const debtLabel = (pick: (part: InvoiceAmounts) => number) => parts.filter(part => pick(part) >= 0.5)
    .map(part => moneyText(pick(part), part.currency)).join(' · ') || t('сумма не указана');
  const docs = [...detail.documents].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const terms = detail.workflow;
  const points: PathPoint[] = [];

  // Договор: сформированный документ, договор в 1С (по нему пришли счета) или связанная карточка договора.
  if (docs[0]) points.push({ key: 'contract', name: t('Договор'), state: 'ok', status: t('Сформирован {v0}', { v0: dm(docs[0].createdAt) }), source: 'ERP' });
  else if (lines.length) points.push({ key: 'contract', name: t('Договор'), state: 'ok', status: t('Найден в 1С'), source: t('1С') });
  else if (detail.record.kind === 'contract' || detail.contracts.length) {
    points.push({ key: 'contract', name: t('Договор'), state: 'ok', status: detail.contracts[0] ? t('Карточка #{v0}', { v0: detail.contracts[0].id }) : t('Карточка договора'), source: 'ERP' });
  } else points.push({ key: 'contract', name: t('Договор'), state: 'todo', status: t('Не сформирован'), source: 'ERP' });

  // Счёт: из 1С по договору карточки.
  const last = lines.reduce<InvoiceLine | null>((max, line) => !max || (line.inv.issuedAt ?? '') > (max.inv.issuedAt ?? '') ? line : max, null);
  if (!last) points.push({ key: 'invoice', name: t('Счёт'), state: 'todo', status: t('Счёта нет'), source: t('1С') });
  else points.push({ key: 'invoice', name: lines.length > 1 ? t('Счета') : t('Счёт'), state: 'ok',
    status: lines.length > 1 ? t('{v0} шт., последний {v1}', { v0: lines.length, v1: dm(last.inv.issuedAt) }) : t('№ {v0} от {v1}', { v0: last.inv.number || '—', v1: dm(last.inv.issuedAt) }), source: t('1С') });

  // Оплата: сколько получено из выставленного, просрочка — по самому старому сроку.
  const worst = lines.filter(line => line.state === 'overdue').sort((a, b) => b.late - a.late)[0];
  const lastPayment = [...detail.payments].sort((a, b) => (b.paidAt ?? '').localeCompare(a.paidAt ?? ''))[0];
  if (!lines.length) points.push({ key: 'pay', name: t('Оплата'), state: 'todo', status: '—', source: t('1С') });
  else if (!worst && parts.some(part => part.closed >= 0.5)) {
    // Просрочка своего счёта важнее: сверку с 1С по закрытому договору показываем, когда её нет.
    points.push({ key: 'pay', name: t('Оплата'), state: 'warn', status: t('Договор не в работе, не оплачено {v0} — сверьте с 1С', { v0: debtLabel(part => part.closed) }), source: t('1С') });
  } else if (worst) points.push({ key: 'pay', name: t('Оплата'), state: 'warn', status: t('Просрочка {v0} дн, ждём {v1}', { v0: worst.late, v1: debtLabel(part => part.overdue + part.waiting) }), source: t('1С') });
  else if (lines.every(line => line.state === 'paid' || line.state === 'written_off') && lines.some(line => line.state === 'written_off')) {
    points.push({ key: 'pay', name: t('Оплата'), state: 'warn', status: t('Остаток закрыт списанием в ERP; оплаты 1С сохранены отдельно'), source: 'ERP' });
  }
  else if (lines.every(line => line.state === 'paid')) {
    points.push({ key: 'pay', name: t('Оплата'), state: 'ok', status: lastPayment?.paidAt ? t('Получена {v0}', { v0: dm(lastPayment.paidAt) }) : t('Получена'), source: t('1С') });
  } else {
    const next = lines.filter(line => line.state !== 'paid' && line.state !== 'written_off' && line.inv.dueAt).sort((a, b) => a.inv.dueAt!.localeCompare(b.inv.dueAt!))[0];
    points.push({ key: 'pay', name: t('Оплата'), state: 'wait',
      status: parts.some(part => part.paid >= 0.5) ? t('Получено {v0}', { v0: paymentLabel(money, detail.record.currency) }) : next ? t('Ждём до {v0}', { v0: dm(next.inv.dueAt) }) : t('Ждём'), source: t('1С') });
  }

  // Исполнение: дата из условий сделки.
  if (terms.actualCompletedAt) points.push({ key: 'done', name: t('Исполнение'), state: 'ok', status: t('Выполнено {v0}', { v0: dm(terms.actualCompletedAt) }), source: 'ERP' });
  else if (terms.plannedDueAt && terms.plannedDueAt < today) points.push({ key: 'done', name: t('Исполнение'), state: 'warn', status: t('План {v0} прошёл', { v0: dm(terms.plannedDueAt) }), source: 'ERP' });
  else points.push({ key: 'done', name: t('Исполнение'), state: 'todo', status: terms.plannedDueAt ? t('План {v0}', { v0: dm(terms.plannedDueAt) }) : t('Срок не указан'), source: 'ERP' });

  points.push(detail.stageActive
    ? { key: 'closed', name: t('Закрыта'), state: 'todo', status: detail.record.stageName ? t('Сейчас: {v0}', { v0: detail.record.stageName }) : t('Этап не выбран'), source: 'ERP' }
    : { key: 'closed', name: t('Закрыта'), state: 'ok', status: detail.record.stageName ?? t('Закрыта'), source: 'ERP' });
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
  const actions: NowItem['actions'] = [{ label: t('Открыть «Деньги»'), act: 'money', primary: true }];
  const drafts = draftInvoices(detail);
  if (drafts.length) {
    const numbers = drafts.map(inv => `№ ${inv.number || '—'}`).join(', ');
    const why = drafts.length > 1
      ? t('счета {v0} в 1С остались черновиками: клиенту они не выставлены и в долг не считаются. Проведите их в 1С — после загрузки они появятся здесь.', { v0: numbers })
      : t('счёт {v0} в 1С остался черновиком: клиенту он не выставлен и в долг не считается. Проведите его в 1С — после загрузки он появится здесь.', { v0: numbers });
    return { key: 'invoice', tone: 'need', title: t('Провести счёт в 1С'), pill: t('черновик'), pillTone: 'warn', why: t('Сумма сделки {v0}, а {v1}', { v0: sum, v1: why }), actions };
  }
  return { key: 'invoice', tone: 'need', title: t('Выставить счёт'), pill: t('счёта нет'), pillTone: 'warn',
    why: client === t('клиент')
      ? t('Сумма сделки {v0}, а счетов по договору в 1С нет. Счёт выставляется в 1С и появится здесь после загрузки; договор связывается по номеру и ИНН клиента.', { v0: sum })
      : t('Сумма сделки {v0}, а счетов по договору в 1С нет. Счёт выставляется в 1С и появится здесь после загрузки; договор связывается по номеру и ИНН «{v1}».', { v0: sum, v1: client }),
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
    return { key: 'docs', tone: 'watch', title: t('Сформировать договор по шаблону'), pill: t('документов нет'), pillTone: 'pri',
      why: t('Документ соберётся из условий сделки и реквизитов клиента, версия сохранится в «Документах».'),
      actions: [{ label: t('Открыть «Документы»'), act: 'docs', primary: true }] };
  }
  if (!caps.canEditTemplates) return null;
  return { key: 'docs', tone: 'watch', title: t('Добавить шаблон договора'), pill: t('шаблонов нет'), pillTone: 'pri',
    why: detail.record.kind === 'deal'
      ? t('Договор собирается из шаблона, а для сделок нет ни одного действующего. Добавьте его в настройках — после этого договор сформируется прямо отсюда.')
      : t('Договор собирается из шаблона, а для договоров нет ни одного действующего. Добавьте его в настройках — после этого договор сформируется прямо отсюда.'),
    actions: [{ label: t('Открыть шаблоны'), act: 'templates', primary: true }] };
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
  const actions: NowItem['actions'] = [{ label: t('Открыть «Документы»'), act: 'docs', primary: true }];
  if (!compared) {
    return { key: 'compare', tone: 'watch', title: t('Сверить экземпляр клиента'), pill: t('не сверен'), pillTone: 'pri',
      why: t('Договор сформирован. Когда клиент пришлёт подписанный экземпляр, загрузите его в «Документах» — сверка покажет, что он поменял.'),
      actions };
  }
  if (compared.payload.verdict !== 'differs') return null;
  const summary = typeof compared.payload.summary === 'string' ? ` ${compared.payload.summary}` : '';
  return { key: 'compare', tone: 'need', title: t('Экземпляр клиента отличается'), pill: t('есть правки'), pillTone: 'warn',
    why: t('Последняя сверка нашла отличия от нашего договора.{v0} Примите правки или согласуйте с клиентом.', { v0: summary }), actions };
}

export function nowItems(detail: WorkflowCaseDetail, today: string): NowItem[] {
  const items: NowItem[] = [];
  const lines = invoiceLines(detail, today);
  const terms = detail.workflow;
  const client = detail.party?.title ?? t('клиент');
  if (!detail.stageActive) return items;
  if (!detail.party) items.push({ key: 'party', tone: 'need', title: t('Выбрать контрагента'), pill: t('нужно ваше решение'), pillTone: 'warn',
    why: t('Без контрагента сделку не связать со счетами и оплатами из 1С, а документам не подставятся реквизиты.'),
    actions: [{ label: t('Открыть карточку'), act: 'card', primary: true }] });
  for (const line of lines.filter(item => item.state === 'overdue').sort((a, b) => b.late - a.late)) {
    const paid = line.inv.paidAmount ?? 0;
    items.push({ key: `late-${line.inv.id}`, tone: 'need', title: t('Получить оплату по счёту № {v0}', { v0: line.inv.number || '—' }), pill: t('просрочка {v0} дн', { v0: line.late }), pillTone: 'bad',
      why: paid >= 0.5
        ? t('Срок был {v0}, ждём {v1}, получено {v2}.', { v0: dueText(line.inv), v1: moneyText(line.rest, line.inv.currency), v2: moneyText(paid, line.inv.currency) })
        : t('Срок был {v0}, ждём {v1}, оплат по счёту в 1С нет.', { v0: dueText(line.inv), v1: moneyText(line.rest, line.inv.currency) }),
      actions: [
        { label: t('Написать клиенту'), act: 'compose', primary: true,
          draft: t('Добрый день! Напоминаем, что {v0} прошёл срок оплаты по счёту № {v1} на {v2}. Если платёж уже ушёл, пришлите, пожалуйста, номер платёжки.', { v0: dm(line.inv.dueAt), v1: line.inv.number || '—', v2: moneyText(line.rest, line.inv.currency) }) },
        { label: t('Счёт в «Деньгах»'), act: 'money' },
      ] });
  }
  for (const line of lines.filter(item => (item.state === 'wait' || item.state === 'partial') && item.inv.dueAt && daysBetween(today, item.inv.dueAt) <= 3)) {
    const days = daysBetween(today, line.inv.dueAt!);
    const note = invoiceDueNote(line.inv.dueSource, line.inv.dueDays);
    items.push({ key: `soon-${line.inv.id}`, tone: 'watch', title: t('Срок оплаты счёта № {v0}: {v1}', { v0: line.inv.number || '—', v1: days === 0 ? t('сегодня') : dm(line.inv.dueAt) }),
      pill: days === 0 ? t('сегодня') : t('через {v0} дн', { v0: days }), pillTone: 'warn',
      why: note
        ? t('Ждём {v0}, срок {v1}. Оплата появится здесь после загрузки из 1С.', { v0: moneyText(line.rest, line.inv.currency), v1: note })
        : t('Ждём {v0}. Оплата появится здесь после загрузки из 1С.', { v0: moneyText(line.rest, line.inv.currency) }),
      actions: [{ label: t('Напомнить клиенту'), act: 'compose', primary: true,
        draft: t('Добрый день! Напоминаем, что {v0} срок оплаты по счёту № {v1} на {v2}.', { v0: dm(line.inv.dueAt), v1: line.inv.number || '—', v2: moneyText(line.rest, line.inv.currency) }) }] });
  }
  if (!lines.length && detail.record.amount != null && detail.party) items.push(invoiceItem(detail, client));
  if (!terms.actualCompletedAt && terms.plannedDueAt && terms.plannedDueAt < today) items.push({ key: 'plan', tone: 'need', title: t('Отметить исполнение или перенести срок'),
    pill: t('план прошёл {v0} дн назад', { v0: daysBetween(terms.plannedDueAt, today) }), pillTone: 'warn',
    why: t('Плановый срок {v0}. Если работа сдана, укажите фактическую дату — путь сделки станет зелёным.', { v0: dm(terms.plannedDueAt) }),
    actions: [{ label: t('Изменить условия'), act: 'edit', primary: true }] });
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
  amount: i18n('сумма'), currency: i18n('валюта'), contactId: i18n('контакт'), notes: i18n('заметки'), paymentTerms: i18n('условия оплаты'),
  plannedDueAt: i18n('плановый срок'), actualCompletedAt: i18n('дата исполнения'), stage: i18n('этап'), stageComment: i18n('комментарий к этапу'),
};
const CHANNEL: Record<string, string> = { email: '@', mail: '@', telegram: 'TG', whatsapp: 'WA', phone: i18n('тел'), call: i18n('тел'), max: 'MAX' };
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
      items.push({ ...base, kind: 'change', badge: null, tone: 'sys', text: t('Этап: {v0} → {v1}', { v0: stageName(event.payload.fromKey), v1: stageName(event.payload.toKey) }) });
    } else if (event.type === 'system' && event.payload.kind === 'document_workflow_updated') {
      const changed = Array.isArray(event.payload.changed) ? (event.payload.changed as string[]).map(key => (CHANGED[key] ? t(CHANGED[key]!) : key)) : [];
      items.push({ ...base, kind: 'change', badge: null, tone: 'sys', text: changed.length ? t('Изменены условия: {v0}', { v0: changed.join(', ') }) : t('Изменены условия сделки') });
    } else if (event.type === 'comment') {
      if (strip(event.text)) items.push({ ...base, kind: 'chat', badge: null, tone: 'note', text: strip(event.text), sub: t('заметка для своих'), ...tableOf(event.text) });
    } else if (event.channel || event.type === 'email') {
      const rawCh = CHANNEL[event.channel ?? 'email'];
      items.push({ ...base, kind: 'chat', badge: rawCh ? t(rawCh) : event.channel, tone: event.direction === 'in' ? 'in' : 'out',
        text: strip(event.text) || t('Без текста'), sub: typeof event.payload.subject === 'string' ? event.payload.subject : undefined, ...tableOf(event.text) });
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
    const rawCh = CHANNEL[action.channel];
    items.push({ id: `h${action.id}`, at: action.createdAt, day: clock.day(action.createdAt), kind: 'chat', who: action.direction === 'in' ? t('Клиент') : t('Мы'), badge: rawCh ? t(rawCh) : action.channel,
      time: clock.time(action.createdAt), tone: action.direction === 'in' ? 'in' : 'out', text: strip(action.text) || t('Без текста'), sub: action.subject || undefined, ...tableOf(action.text) });
  }
  for (const doc of detail.documents) {
    items.push({ id: `d${doc.id}`, at: doc.createdAt, day: clock.day(doc.createdAt), kind: 'docs', who: 'ERP', badge: null, time: clock.time(doc.createdAt), tone: 'sys',
      text: t('Сформирован документ «{v0}»', { v0: doc.name }), sub: doc.isCurrent ? t('актуальная версия') : t('условия с тех пор менялись') });
  }
  for (const inv of detail.invoices.filter(item => item.match === 'contract' && item.issuedAt && isIssuedInvoice(item.state))) {
    items.push({ id: `i${inv.id}`, at: `${inv.issuedAt}T00:00:00`, day: inv.issuedAt!, kind: 'money', who: t('1С'), badge: null, time: null, tone: 'sys',
      text: inv.dueAt
        ? t('Счёт № {v0} на {v1}, оплатить до {v2}', { v0: inv.number || '—', v1: moneyText(inv.amount, inv.currency), v2: dueText(inv) })
        : t('Счёт № {v0} на {v1}', { v0: inv.number || '—', v1: moneyText(inv.amount, inv.currency) }) });
  }
  // Нулевые строки поступлений 1С (сторно, пустые выписки) в ленту не попадают.
  for (const pay of detail.payments.filter(item => item.paidAt && (item.amount == null || Math.abs(item.amount) >= 0.5))) {
    items.push({ id: `p${pay.id}`, at: `${pay.paidAt}T00:00:00`, day: pay.paidAt!, kind: 'money', who: t('1С'), badge: null, time: null, tone: 'in',
      text: pay.invoiceNumber
        ? t('Поступила оплата {v0} по счёту № {v1}', { v0: moneyText(pay.amount, pay.currency), v1: pay.invoiceNumber })
        : t('Поступила оплата {v0}', { v0: moneyText(pay.amount, pay.currency) }), sub: pay.number ? t('п/п № {v0}', { v0: pay.number }) : undefined });
  }
  // Порядок по дню, внутри дня по времени: у счетов и оплат из 1С времени нет, они идут первыми в своём дне.
  return items.sort((a, b) => a.day.localeCompare(b.day) || a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
}

const WEEKDAYS = [
  i18n('воскресенье'), i18n('понедельник'), i18n('вторник'), i18n('среда'),
  i18n('четверг'), i18n('пятница'), i18n('суббота'),
];
const MONTHS = [
  i18n('января'), i18n('февраля'), i18n('марта'), i18n('апреля'), i18n('мая'), i18n('июня'),
  i18n('июля'), i18n('августа'), i18n('сентября'), i18n('октября'), i18n('ноября'), i18n('декабря'),
];
/** «сегодня, 10 октября»; любой другой день — с годом: «пятница, 2 октября 2026». */
export function dayLabel(date: string, today: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  const diff = daysBetween(date, today);
  const monthRaw = MONTHS[d.getUTCMonth()];
  const weekdayRaw = WEEKDAYS[d.getUTCDay()];
  const tail = `${d.getUTCDate()} ${monthRaw ? t(monthRaw) : ''}${diff === 0 ? '' : ` ${date.slice(0, 4)}`}`;
  return `${diff === 0 ? t('сегодня') : diff === 1 ? t('вчера') : (weekdayRaw ? t(weekdayRaw) : '')}, ${tail}`;
}
