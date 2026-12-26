import { isValidInn } from '@avateam/shared';
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { recordReadScopeSql, type Viewer } from '../records.js';
import { applyFieldViewRules, fieldRuleCache } from '../permissions.js';

export interface DuplicateCandidate { id: number; title: string; objectTypeKey: string; data: Record<string, unknown>; }
export interface DuplicateGroup { reasons: string[]; records: Array<{ id: number; title: string; objectTypeKey: string }>; }
const PUBLIC_MAIL_DOMAINS = new Set(['gmail.com', 'mail.ru', 'bk.ru', 'list.ru', 'inbox.ru', 'yandex.ru', 'ya.ru', 'outlook.com', 'hotmail.com', 'icloud.com']);
function scalar(value: unknown): string { return typeof value === 'string' || typeof value === 'number' ? String(value).trim() : ''; }
export function normalizedDuplicateValues(record: DuplicateCandidate): Array<{ key: string; reason: string }> {
  const result: Array<{ key: string; reason: string }> = [];
  const name = record.title.toLocaleLowerCase('ru-RU').replace(/ё/g, 'е').replace(/\b(?:llc|ltd|inc)\b/gi, '').replace(/(?:^|\s)(?:ооо|оао|зао|пао|ао|ип)(?=\s|$)/gi, ' ').replace(/[^\p{L}\p{N}]+/gu, '');
  if (name.length >= 3) result.push({ key: `name:${name}`, reason: 'Совпадает название' });
  const rawPhone = scalar(record.data.phone);
  let phone = rawPhone.replace(/\D/g, '');
  if (phone.length === 11 && /^[78]/.test(phone)) phone = `7${phone.slice(1)}`;
  if (phone.length >= 7 && phone.length <= 15) result.push({ key: `phone:${phone}`, reason: 'Совпадает телефон' });
  const inn = scalar(record.data.inn).replace(/[\s-]/g, '');
  if (isValidInn(inn)) result.push({ key: `inn:${inn}`, reason: 'Совпадает ИНН' });
  const email = scalar(record.data.email).toLocaleLowerCase('en-US');
  const validEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  if (validEmail) result.push({ key: `email:${email}`, reason: 'Совпадает email' });

  // Почта и сайт могут принадлежать разным доменам. Один и тот же домен
  // учитываем один раз, иначе запись попадёт в группу сама с собой.
  if (record.objectTypeKey === 'counterparty') {
    const domains = new Set<string>();
    function addDomain(host: string) {
      const domain = host.replace(/^www\./, '').replace(/\.$/, '');
      if (domain.includes('.') && !PUBLIC_MAIL_DOMAINS.has(domain)) domains.add(domain);
    }
    if (validEmail) addDomain(email.slice(email.indexOf('@') + 1));
    const site = scalar(record.data.website ?? record.data.site ?? record.data.url);
    if (site) {
      try { addDomain(new URL(/^[a-z]+:\/\//i.test(site) ? site : `https://${site}`).hostname.toLowerCase()); }
      catch { /* Некорректный адрес сайта не мешает сравнению по почте. */ }
    }
    for (const domain of domains) result.push({ key: `domain:${domain}`, reason: 'Совпадает домен' });
  }
  return result;
}

/** Один индекс по каждому признаку, без квадратичного сравнения всех клиентов. */
export function possibleDuplicateGroups(records: readonly DuplicateCandidate[]): DuplicateGroup[] {
  const byValue = new Map<string, { reason: string; records: DuplicateCandidate[] }>();
  for (const record of records) {
    for (const criterion of normalizedDuplicateValues(record)) {
      const key = `${record.objectTypeKey}:${criterion.key}`;
      const group = byValue.get(key) ?? { reason: criterion.reason, records: [] };
      group.records.push(record); byValue.set(key, group);
    }
  }
  const byMembers = new Map<string, DuplicateGroup>();
  for (const group of byValue.values()) {
    if (group.records.length < 2) continue;
    const members = [...group.records].sort((a, b) => a.id - b.id);
    const key = members.map(record => record.id).join(',');
    const existing = byMembers.get(key);
    if (existing) { if (!existing.reasons.includes(group.reason)) existing.reasons.push(group.reason); continue; }
    byMembers.set(key, { reasons: [group.reason], records: members.map(({ id, title, objectTypeKey }) => ({ id, title, objectTypeKey })) });
  }
  return [...byMembers.values()].sort((a, b) => b.reasons.length - a.reasons.length || a.records[0]!.id - b.records[0]!.id);
}

const SOURCE_LIMIT = 10_000;
export async function listPossibleDuplicates(viewer: Viewer) {
  const params: unknown[] = [await accountId(), ['counterparty', 'contact'], SOURCE_LIMIT + 1];
  const scope = recordReadScopeSql(viewer, params);
  const rows = (await pool.query(`SELECT r.id,r.title,ot.key AS "objectTypeKey",r.object_type_id AS "objectTypeId",r.data
    FROM records r JOIN object_types ot ON ot.id=r.object_type_id
    WHERE r.account_id=$1 AND ot.key=ANY($2::text[]) AND r.deleted_at IS NULL AND r.delete_requested_at IS NULL ${scope}
    ORDER BY r.id LIMIT $3`, params)).rows as Array<DuplicateCandidate & { objectTypeId: number }>;
  const rulesOf = fieldRuleCache(viewer.role);
  const visible: DuplicateCandidate[] = [];
  for (const row of rows.slice(0, SOURCE_LIMIT)) visible.push({ ...row, data: applyFieldViewRules(await rulesOf(row.objectTypeId), row.data) });
  return { groups: possibleDuplicateGroups(visible), checked: visible.length, truncated: rows.length > SOURCE_LIMIT };
}
