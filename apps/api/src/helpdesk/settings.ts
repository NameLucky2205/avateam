/**
 * Настройка распределения обращений: общая очередь или автоматически.
 *
 * Хранится в account_settings (ключ helpdesk.distribution), как правила агентов
 * и ответственный за баги. По умолчанию — очередь: операторы берут обращения
 * сами, от этого зависит их фонд оплаты труда (решение владельца 12.10.2026).
 */
import { parseReplyTemplates, type ReplyTemplate } from '@avateam/shared';
import { type Db } from '../db.js';
import { saveAccountSetting } from '../account-settings-audit.js';

export type DistributionMode = 'queue' | 'auto';

export const DISTRIBUTION_KEY = 'helpdesk.distribution';

export interface DistributionSetting {
  mode: DistributionMode;
  updatedAt: string | null;
  updatedBy: number | null;
}

const DEFAULT_SETTING: DistributionSetting = { mode: 'queue', updatedAt: null, updatedBy: null };

/** Сохранённое значение → настройка. Всё непонятное — очередь: молча раздавать нельзя. */
export function parseDistribution(raw: unknown): DistributionSetting {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return DEFAULT_SETTING;
  const value = raw as Record<string, unknown>;
  return {
    mode: value.mode === 'auto' ? 'auto' : 'queue',
    updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : null,
    updatedBy: typeof value.updatedBy === 'number' ? value.updatedBy : null,
  };
}

export async function getDistribution(db: Db, acc: number): Promise<DistributionSetting> {
  const row = (await db.query(
    'SELECT value FROM account_settings WHERE account_id=$1 AND key=$2', [acc, DISTRIBUTION_KEY]
  )).rows[0] as { value: unknown } | undefined;
  return parseDistribution(row?.value);
}

export async function saveDistribution(
  acc: number, mode: DistributionMode, actorId: number
): Promise<DistributionSetting> {
  const next: DistributionSetting = { mode, updatedAt: new Date().toISOString(), updatedBy: actorId };
  await saveAccountSetting(acc, DISTRIBUTION_KEY, next);
  return next;
}

// ─── Шаблоны ответов клиенту ─────────────────────────────────────────────────

export const REPLY_TEMPLATES_KEY = 'helpdesk.replyTemplates';

export async function getReplyTemplates(db: Db, acc: number): Promise<ReplyTemplate[]> {
  const row = (await db.query(
    'SELECT value FROM account_settings WHERE account_id=$1 AND key=$2', [acc, REPLY_TEMPLATES_KEY]
  )).rows[0] as { value: unknown } | undefined;
  return parseReplyTemplates(row?.value);
}

export async function saveReplyTemplates(acc: number, raw: unknown): Promise<ReplyTemplate[]> {
  const list = parseReplyTemplates(raw);
  await saveAccountSetting(acc, REPLY_TEMPLATES_KEY, list);
  return list;
}
