import { zonedParts } from '@avateam/shared';
import { z } from 'zod';
import { boundedArray } from '../security/bounded-array.js';

const sourceId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullish();
const clock = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, 'Укажите время в формате ЧЧ:ММ');
const operatorShiftSchema = z.object({
  days: boundedArray(z.number().int().min(1).max(7), 7)
    .refine((days) => days.length > 0 && new Set(days).size === days.length, 'Выберите дни начала смены без повторов'),
  from: clock,
  to: clock,
}).refine((shift) => shift.from !== shift.to, 'Начало и конец смены должны отличаться');

export const routingRuleSchema = z.object({
  id: z.string().trim().min(1).max(80), name: z.string().trim().min(1).max(120), enabled: z.boolean().default(true),
  channel: z.enum(['telegram', 'max', 'whatsapp', 'email']).nullable().optional(),
  botId: sourceId,
  mailboxId: sourceId,
  topic: z.string().trim().max(300).default(''),
  clientIds: boundedArray(z.number().int().positive(), 100).default([]),
  keywords: boundedArray(z.string().trim().min(1).max(100), 30).default([]),
  skill: z.string().trim().max(80).default(''),
  operatorIds: boundedArray(z.number().int().positive(), 100).default([]),
  responsibleId: z.number().int().positive().nullable().optional(),
}).refine((rule) => rule.mailboxId == null || rule.channel === 'email', 'Выберите почтовый канал для ящика')
  .refine((rule) => rule.botId == null || (rule.channel != null && rule.channel !== 'email'), 'Выберите канал бота');
export const routingSettingsSchema = z.object({
  rules: boundedArray(routingRuleSchema, 100).default([]),
  operatorSkills: boundedArray(z.object({
    userId: z.number().int().positive(), skills: boundedArray(z.string().trim().min(1).max(80), 30),
    shift: operatorShiftSchema.optional(),
  }), 1000).default([]),
  warningMinutes: z.number().int().min(0).max(10080).default(15),
});
export type RoutingRule = z.infer<typeof routingRuleSchema>;
export type RoutingSettings = z.infer<typeof routingSettingsSchema>;
export interface RoutingContext {
  channel: string; title: string; text: string; contactId: number | null; counterpartyId: number | null;
  /** Строки из payload первого входящего сообщения. У WhatsApp via обозначает номер, а не ящик. */
  via?: string | null;
  botId?: string | null;
}
const folded = (value: string): string => value.toLocaleLowerCase('ru').trim();

export function ruleMatches(rule: RoutingRule, context: RoutingContext): boolean {
  if (!rule.enabled || (rule.channel && rule.channel !== context.channel)) return false;
  if (rule.mailboxId != null && String(rule.mailboxId) !== context.via) return false;
  if (rule.botId != null && String(rule.botId) !== context.botId) return false;
  if (rule.topic && !folded(context.title).includes(folded(rule.topic))) return false;
  if (rule.clientIds.length && !rule.clientIds.some((id) => id === context.contactId || id === context.counterpartyId)) return false;
  if (rule.keywords.length && !rule.keywords.some((word) => folded(`${context.title}\n${context.text}`).includes(folded(word)))) return false;
  return true;
}

/** Первое подходящее правило; кандидаты остаются операторами этой линии. */
export function routingCandidates(settings: RoutingSettings, context: RoutingContext, lineIds: readonly number[]) {
  const rule = settings.rules.find((item) => ruleMatches(item, context));
  if (!rule) return { ids: [...lineIds], ruleId: null, responsibleId: null };
  let ids = lineIds.filter((id) => !rule.operatorIds.length || rule.operatorIds.includes(id));
  if (rule.skill) {
    ids = ids.filter((id) => settings.operatorSkills.some((operator) => operator.userId === id
      && operator.skills.some((skill) => folded(skill) === folded(rule.skill))));
  }
  return { ids, ruleId: rule.id, responsibleId: rule.responsibleId ?? null };
}

/** Смена в поясе организации. Дни задают начало смены, включая ночную. Без смены ограничений нет. */
export function operatorsOnShift(settings: RoutingSettings, ids: number[], now: Date, timeZone: string): number[] {
  const shifts = new Map(settings.operatorSkills.filter((person) => person.shift)
    .map((person) => [person.userId, person.shift]));
  if (!shifts.size) return ids;
  const { year, month, day, hour, minute } = zonedParts(now, timeZone);
  const today = new Date(Date.UTC(year, month - 1, day)).getUTCDay() || 7;
  const time = String(hour).padStart(2, '0') + ':' + String(minute).padStart(2, '0');
  return ids.filter((id) => {
    const shift = shifts.get(id);
    if (!shift) return true;
    const { days, from, to } = shift;
    if (from < to) return days.includes(today) && time >= from && time < to;
    return (days.includes(today) && time >= from) || (days.includes(today - 1 || 7) && time < to);
  });
}
