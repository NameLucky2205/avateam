/**
 * Линии обращений для экрана настроек: какой бот → кто его операторы.
 *
 * Тумблер автораспределения раздаёт обращения операторам линии, а если у бота
 * они не заданы — всей команде. Без этого списка администратор включил бы
 * распределение вслепую и узнал бы, что обращения уходят людям не из поддержки,
 * уже от клиентов.
 */
import { pool } from '../db.js';
import { OPERATOR_SQL } from './operators.js';

export interface LineOperator { id: number; name: string }

export interface LineOverview {
  botId: number | null;
  title: string;
  channel: string | null;
  isActive: boolean;
  /** Откуда операторы: из настроек бота, из команды, или их нет совсем. */
  source: 'bot' | 'team' | 'none';
  teamName: string | null;
  operators: LineOperator[];
}

interface BotRow { id: number; title: string; channel: string; isActive: boolean; teamId: number | null; ids: number[] }
interface TeamRow { id: number; name: string }

const STAFF_SQL = OPERATOR_SQL;
const NAME_SQL = `COALESCE(NULLIF(btrim(COALESCE(u.name,'') || ' ' || COALESCE(u.surname,'')), ''), u.login)`;

async function staffByIds(acc: number, ids: number[]): Promise<LineOperator[]> {
  if (!ids.length) return [];
  return (await pool.query(
    `SELECT u.id, ${NAME_SQL} AS name FROM users u
      WHERE u.account_id = $1 AND u.id = ANY($2::bigint[]) AND ${STAFF_SQL} ORDER BY u.id`,
    [acc, ids]
  )).rows.map((r: { id: number | string; name: string }) => ({ id: Number(r.id), name: r.name }));
}

async function teamMembers(acc: number, teamId: number | null): Promise<LineOperator[]> {
  if (teamId == null) return [];
  return (await pool.query(
    `SELECT u.id, ${NAME_SQL} AS name FROM team_members tm JOIN users u ON u.id = tm.user_id
      WHERE tm.team_id = $2 AND u.account_id = $1 AND ${STAFF_SQL} ORDER BY u.id`,
    [acc, teamId]
  )).rows.map((r: { id: number | string; name: string }) => ({ id: Number(r.id), name: r.name }));
}

async function line(
  acc: number, base: Omit<LineOverview, 'source' | 'teamName' | 'operators'>, ids: number[], team: TeamRow | null
): Promise<LineOverview> {
  const own = await staffByIds(acc, ids);
  if (own.length) return { ...base, source: 'bot', teamName: team?.name ?? null, operators: own };
  const members = await teamMembers(acc, team?.id ?? null);
  return { ...base, source: members.length ? 'team' : 'none', teamName: team?.name ?? null, operators: members };
}

/** Все боты аккаунта и «без бота» (почта, созданные вручную) — с их операторами. */
export async function linesOverview(acc: number): Promise<LineOverview[]> {
  const teams = (await pool.query(
    'SELECT id, name, is_default AS "isDefault" FROM teams WHERE account_id = $1', [acc]
  )).rows as (TeamRow & { isDefault: boolean })[];
  const teamOf = (id: number | null): TeamRow | null =>
    teams.find((t) => t.id === Number(id)) ?? teams.find((t) => t.isDefault) ?? null;
  const bots = (await pool.query(
    `SELECT id, title, channel, is_active AS "isActive", team_id AS "teamId", to_jsonb(assignee_ids) AS ids
       FROM channel_bots WHERE account_id = $1 ORDER BY channel, title, id`,
    [acc]
  )).rows as BotRow[];
  const lines = await Promise.all(bots.map((b) => line(acc,
    { botId: Number(b.id), title: b.title, channel: b.channel, isActive: b.isActive }, b.ids ?? [], teamOf(b.teamId))));
  const boxes = (await pool.query(
    `SELECT id, imap_user AS address, enabled, support_team_id AS "teamId" FROM email_imap_accounts
      WHERE account_id = $1 AND support_line ORDER BY imap_user, id`, [acc]
  )).rows as { id: number; address: string; enabled: boolean; teamId: number | null }[];
  const mailLines = await Promise.all(boxes.map((b) => line(acc,
    { botId: null, title: b.address, channel: 'email', isActive: b.enabled }, [], teamOf(b.teamId))));
  const withoutBot = await line(acc,
    { botId: null, title: 'Обращения без бота и ящика поддержки', channel: null, isActive: true }, [], teamOf(null));
  return [...lines, ...mailLines, withoutBot];
}
