// Схемы и типы ответов 1С для расчётов, счетов на оплату и остатков «Хватит ли
// денег». Вынесены из onec.ts, чтобы клиент не разрастался; читает их только он.

import { z } from 'zod';

export type OnecInvoiceKind = 'customer' | 'supplier';
export const settlementBalanceSchema = z.object({ Контрагент_Key: z.string().optional(), СуммаBalance: z.number().finite().optional() }).passthrough();
export const settlementRecordSchema = z.object({
  Period: z.string(), RecordType: z.enum(['Receipt', 'Expense']), Active: z.boolean().optional(),
  Контрагент_Key: z.string().optional(), ТипРасчетов: z.string().optional(), Сумма: z.number().finite(),
}).passthrough();
export const invoicePaymentSchema = z.object({
  СчетНаОплату: z.string().optional(), СчетНаОплату_Type: z.string().optional(), СуммаTurnover: z.number().finite().optional(),
  СуммаОплатыTurnover: z.number().finite().optional(), СуммаАвансаTurnover: z.number().finite().optional(),
}).passthrough();
export const invoiceDocumentSchema = z.object({
  Ref_Key: z.string().uuid(), Number: z.string(), Date: z.string(), Posted: z.boolean(), DeletionMark: z.boolean(),
  Контрагент_Key: z.string().optional(), СуммаДокумента: z.number().finite().optional(), ОплатаДо: z.string().optional(),
  ПлатежныйКалендарь: z.array(z.object({ ДатаОплаты: z.string(), СуммаОплаты: z.number().finite() }).passthrough()).optional(),
}).passthrough();
/** Остаток расчётов по контрагенту: плюс — долг покупателя или прочего нам, наш — поставщику; минус — аванс. */
export interface OnecSettlementBalance { partyRef: string | null; amount: number }
/** Запись расчётов: приход увеличивает остаток, расход уменьшает; тип — «Долг» или «Аванс» (у прочих — null). */
export interface OnecSettlementRecord { date: string; partyRef: string | null; receipt: boolean; type: 'debt' | 'advance' | null; amount: number }
/** Сколько по счёту ещё не оплачено: сумма минус оплата и зачтённый аванс. */
export interface OnecInvoiceRest { ref: string; kind: OnecInvoiceKind; rest: number }
/** Счёт: шапка и этапы оплаты из табличной части «Платёжный календарь»; даты — ГГГГ-ММ-ДД. */
export interface OnecInvoiceDocument {
  ref: string; kind: OnecInvoiceKind; number: string; date: string; partyRef: string | null;
  /** «Оплатить до» — только у счетов покупателям; null — не указано. */
  dueDate: string | null; posted: boolean; deleted: boolean; total: number;
  stages: Array<{ date: string; amount: number }>;
}
export const keyedBalanceSchema = z.object({ СуммаBalance: z.number().finite().optional() }).passthrough();
export const loanBalanceSchema = z.object({
  ДоговорКредитаЗайма_Key: z.string().optional(), ВидДоговора: z.string().optional(),
  ОсновнойДолгBalance: z.number().finite().optional(), ПроцентыBalance: z.number().finite().optional(),
}).passthrough();
export const cashMethodSchema = z.object({
  Статья_Key: z.string().optional(), СуммаДоходовTurnover: z.number().finite().optional(), СуммаРасходовTurnover: z.number().finite().optional(),
}).passthrough();
/** Остаток регистра по одному измерению: по сотруднику, виду налога, счёту учёта. */
export interface OnecKeyedBalance { ref: string | null; amount: number }
/** Кредит или заём: минус у полученного — наш долг; вид договора — как в 1С («КредитПолученный», …). */
export interface OnecLoanBalance { contractRef: string | null; kind: string; principal: number; interest: number }
/** Доходы и расходы по оплате за период — по статье ДДС. */
export interface OnecCashMethodTurnover { itemRef: string | null; income: number; outcome: number }
/** День ГГГГ-ММ-ДД или null: пустую дату 1С отдаёт как 0001-01-01. */
export function dayOrNull(value: string | undefined): string | null {
  const d = value?.slice(0, 10) ?? '';
  return /^\d{4}-\d{2}-\d{2}$/.test(d) && !d.startsWith('0001') ? d : null;
}
