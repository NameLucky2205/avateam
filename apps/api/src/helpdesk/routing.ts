import { t } from '@avateam/shared';
import { pool, type Db } from '../db.js';
import { saveAccountSetting } from '../account-settings-audit.js';
import { OPERATOR_SQL } from './operators.js';
import { routingSettingsSchema, type RoutingSettings } from './routing-rules.js';
const KEY = 'helpdesk.routing';

export async function getRoutingSettings(db: Db, accountId: number): Promise<RoutingSettings> {
  const row = (await db.query('SELECT value FROM account_settings WHERE account_id=$1 AND key=$2', [accountId, KEY])).rows[0];
  const parsed = routingSettingsSchema.safeParse(row?.value ?? {});
  return parsed.success ? parsed.data : routingSettingsSchema.parse({});
}

export async function saveRoutingSettings(accountId: number, raw: unknown): Promise<RoutingSettings> {
  const settings = routingSettingsSchema.parse(raw);
  if (new Set(settings.operatorSkills.map((person) => person.userId)).size !== settings.operatorSkills.length) {
    throw Object.assign(new Error('Укажите настройки каждого сотрудника один раз'), { status: 400 });
  }
  const boxes = [...new Set(settings.rules.flatMap((rule) => rule.mailboxId == null ? [] : [rule.mailboxId]))];
  if (boxes.length) {
    const valid = await pool.query(`SELECT id FROM email_imap_accounts WHERE account_id=$1 AND support_line AND id=ANY($2::bigint[])`,
      [accountId, boxes]);
    if (valid.rowCount !== boxes.length) throw Object.assign(new Error('Выберите ящик поддержки своего аккаунта'), { status: 400 });
  }
  const bots = [...new Set(settings.rules.flatMap((rule) => rule.botId == null ? [] : [rule.botId]))];
  if (bots.length) {
    const valid = await pool.query<{ id: number; channel: string }>(
      'SELECT id, channel FROM channel_bots WHERE account_id=$1 AND id=ANY($2::bigint[])', [accountId, bots]);
    const channels = new Map(valid.rows.map((row) => [Number(row.id), row.channel]));
    if (settings.rules.some((rule) => rule.botId != null && channels.get(rule.botId) !== rule.channel)) {
      throw Object.assign(new Error('Выберите линию этого канала в своём аккаунте'), { status: 400 });
    }
  }
  const ids = [...new Set([...settings.operatorSkills.map((person) => person.userId),
    ...settings.rules.flatMap((rule) => [...rule.operatorIds, ...(rule.responsibleId ? [rule.responsibleId] : [])])])];
  if (ids.length) {
    const res = await pool.query<{
      id: number | string;
      name: string | null;
      isActiveOperator: boolean;
      isStaffUser: boolean;
    }>(
      `SELECT u.id,
              COALESCE(NULLIF(btrim(COALESCE(u.name,'') || ' ' || COALESCE(u.surname,'')), ''), u.login) AS name,
              (${OPERATOR_SQL}) AS "isActiveOperator",
              (u.kind = 'staff' AND u.is_staff AND u.type = 'user') AS "isStaffUser"
         FROM users u
        WHERE u.account_id=$1 AND u.id=ANY($2::bigint[])`,
      [accountId, ids],
    );
    const usersById = new Map(res.rows.map((row) => [Number(row.id), row]));
    const hasNonActive = ids.some((id) => !usersById.get(id)?.isActiveOperator);
    if (hasNonActive) {
      // Деактивированный сотрудник своего аккаунта в уже сохранённом или отключённом правиле
      // не должен блокировать сохранение остальных настроек (например, warningMinutes или
      // отключение правила, #567). Новое добавление неактивного или чужого/недоступного
      // пользователя отклоняется с указанием конкретного правила и сотрудника.
      const existing = await getRoutingSettings(pool, accountId);
      const existingRuleById = new Map(existing.rules.map((r) => [r.id, r]));
      const existingSkillUserIds = new Set(existing.operatorSkills.map((p) => p.userId));
      const labelOf = (id: number): string => {
        const u = usersById.get(id);
        return u?.name ? `${u.name} (#${id})` : `#${id}`;
      };

      for (const rule of settings.rules) {
        const prev = existingRuleById.get(rule.id);
        for (const uid of rule.operatorIds) {
          const u = usersById.get(uid);
          if (u?.isActiveOperator) continue;
          if (!u || !u.isStaffUser) {
            throw Object.assign(
              new Error(t('В правиле «{rule}» указан недоступный сотрудник {user}', { rule: rule.name, user: labelOf(uid) })),
              { status: 400 },
            );
          }
          const preserved = !rule.enabled || Boolean(prev?.operatorIds.includes(uid));
          if (!preserved) {
            throw Object.assign(
              new Error(t('В правиле «{rule}» указан неактивный сотрудник {user} — уберите его или отключите правило', { rule: rule.name, user: labelOf(uid) })),
              { status: 400 },
            );
          }
        }
        if (rule.responsibleId != null) {
          const uid = rule.responsibleId;
          const u = usersById.get(uid);
          if (!u?.isActiveOperator) {
            if (!u || !u.isStaffUser) {
              throw Object.assign(
                new Error(t('В правиле «{rule}» указан недоступный ответственный {user}', { rule: rule.name, user: labelOf(uid) })),
                { status: 400 },
              );
            }
            const preserved = !rule.enabled || prev?.responsibleId === uid;
            if (!preserved) {
              throw Object.assign(
                new Error(t('В правиле «{rule}» указан неактивный ответственный {user} — выберите другого или отключите правило', { rule: rule.name, user: labelOf(uid) })),
                { status: 400 },
              );
            }
          }
        }
      }

      for (const person of settings.operatorSkills) {
        const u = usersById.get(person.userId);
        if (u?.isActiveOperator) continue;
        if (!u || !u.isStaffUser) {
          throw Object.assign(
            new Error(t('В настройках операторов указан недоступный сотрудник {user}', { user: labelOf(person.userId) })),
            { status: 400 },
          );
        }
        if (!existingSkillUserIds.has(person.userId)) {
          throw Object.assign(
            new Error(t('В настройках операторов указан неактивный сотрудник {user}', { user: labelOf(person.userId) })),
            { status: 400 },
          );
        }
      }
    }
  }
  const clients = [...new Set(settings.rules.flatMap((rule) => rule.clientIds))];
  if (clients.length) {
    const valid = await pool.query(`SELECT r.id FROM records r JOIN object_types ot ON ot.id=r.object_type_id
      WHERE r.account_id=$1 AND r.id=ANY($2::bigint[]) AND r.deleted_at IS NULL AND ot.key IN('contact','counterparty')`, [accountId, clients]);
    if (valid.rowCount !== clients.length) throw Object.assign(new Error('Один из клиентов правила не найден'), { status: 400 });
  }
  if (new Set(settings.rules.map((rule) => rule.id)).size !== settings.rules.length) {
    throw Object.assign(new Error('У правил должны быть разные идентификаторы'), { status: 400 });
  }
  await saveAccountSetting(accountId, KEY, settings);
  return settings;
}
