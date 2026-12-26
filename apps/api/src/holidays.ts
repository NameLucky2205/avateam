import { z } from 'zod';
import {
  HOLIDAY_THEME_LIMIT, holidayPreferencesSchema, holidayThemeSchema,
  type HolidayPreferences, type HolidayState, type HolidayTheme,
} from '@avateam/shared';
import { changeAccountSetting } from './account-settings-audit.js';
import type { viewerOf } from './auth/middleware.js';
import { pool, tx, type Db } from './db.js';
import { accountId, accountTimezone } from './metamodel.js';
import { hasPermissionRole } from './permission-context.js';
import { boundedArray } from './security/bounded-array.js';
import { zonedToday } from './time-rules.js';

const KEY = 'appearance.holidays';
type Viewer = ReturnType<typeof viewerOf>;
type Calendar = Pick<HolidayState, 'themes' | 'revision'>;

export const holidayCalendarSchema = z.object({
  revision: z.number().int().nonnegative().safe(),
  themes: boundedArray(holidayThemeSchema, HOLIDAY_THEME_LIMIT),
}).strict().superRefine(({ themes }, ctx) => {
  if (new Set(themes.map((theme) => theme.id)).size !== themes.length) {
    ctx.addIssue({ code: 'custom', message: 'У каждого праздника должен быть свой идентификатор' });
  }
  // Дата окончания тоже входит в праздник. Черновики можно готовить на любые даты.
  const enabled = themes.filter((theme) => theme.enabled).sort((a, b) => a.startDate.localeCompare(b.startDate));
  const index = enabled.findIndex((theme, i) => i > 0 && enabled[i - 1]!.endDate >= theme.startDate);
  if (index > 0) {
    ctx.addIssue({ code: 'custom', message: `Периоды «${enabled[index - 1]!.title}» и «${enabled[index]!.title}» пересекаются. Измените даты или отключите одну из тем.` });
  }
});

const themeId = z.string().uuid().toLowerCase();
export const holidayOverrideSchema = z.union([
  z.object({ themeId, preferences: holidayPreferencesSchema.nullable() }).strict(),
  z.object({ themeId, dismiss: z.literal(true) }).strict(),
]);

function canManage(viewer: Viewer) {
  return viewer.role === 'owner' || (viewer.role === 'admin' && !hasPermissionRole());
}

function assertStaff(viewer: Viewer): void {
  if (!viewer.isStaff) throw Object.assign(new Error('Оформление доступно только сотрудникам'), { status: 403 });
}

function calendarOf(value: unknown): Calendar {
  return value === undefined ? { revision: 0, themes: [] } : holidayCalendarSchema.parse(value);
}

async function loadCalendar(acc: number, db: Db): Promise<Calendar> {
  const result = await db.query('SELECT value FROM account_settings WHERE account_id=$1 AND key=$2', [acc, KEY]);
  return calendarOf(result.rows[0]?.value);
}

function activeTheme(calendar: Calendar, today: string): HolidayTheme | null {
  return calendar.themes.find((t) => t.enabled && t.startDate <= today && today <= t.endDate) ?? null;
}

export async function holidayState(viewer: Viewer): Promise<HolidayState> {
  assertStaff(viewer);
  const acc = await accountId();
  const timeZone = await accountTimezone();
  const today = zonedToday(new Date(), timeZone);
  const calendar = await loadCalendar(acc, pool);
  const active = activeTheme(calendar, today);
  const manager = canManage(viewer);
  const badges: Record<string, string> = {};
  let preferences: HolidayPreferences | null = null;
  let welcomeSeen = !active;
  if (active) {
    // Нет ключа — первый вход. JSON null — окно уже закрывали, действуют настройки организации.
    // Без переопределения значок берётся из темы. Пустая строка явно снимает его.
    // Из чужих настроек наружу и в приложение попадает только сам значок.
    const rows = await pool.query<{ id: number; own: HolidayPreferences | null; badge: string | null }>(
      `SELECT p.user_id AS id, CASE WHEN p.user_id=$3 THEN h.pref END AS own,
              CASE WHEN h.pref->>'mode'='off' THEN '' ELSE h.pref->>'badge' END AS badge
         FROM user_ui_prefs p JOIN users u ON u.account_id=p.account_id AND u.id=p.user_id
         CROSS JOIN LATERAL (SELECT p.prefs->'holidayThemes'->$2::text AS pref) h
        WHERE p.account_id=$1 AND u.is_staff AND u.status='active' AND h.pref IS NOT NULL
          AND (p.user_id=$3 OR h.pref <> 'null'::jsonb)`,
      [acc, active.id, viewer.userId],
    );
    for (const row of rows.rows) {
      if (row.badge !== null) badges[row.id] = row.badge;
      if (row.id === viewer.userId) {
        preferences = row.own;
        welcomeSeen = true;
      }
    }
  }
  return {
    today, timeZone, active, preferences, welcomeSeen, badges, canManage: manager,
    themes: manager ? calendar.themes : [], revision: manager ? calendar.revision : 0,
  };
}

export async function saveHolidayCalendar(viewer: Viewer, input: Calendar): Promise<void> {
  assertStaff(viewer);
  if (!canManage(viewer)) throw Object.assign(new Error('Только администратор может настроить праздники'), { status: 403 });
  const acc = await accountId();
  await changeAccountSetting(acc, KEY, async (value, db) => {
    const current = calendarOf(value);
    if (input.revision !== current.revision) {
      throw Object.assign(new Error('Календарь праздников изменился. Обновите список и повторите правку.'), { status: 409 });
    }
    const ids = new Set(input.themes.map((theme) => theme.id));
    const removed = current.themes.map((theme) => theme.id).filter((id) => !ids.has(id));
    if (removed.length) {
      await db.query(
        `UPDATE user_ui_prefs SET prefs=jsonb_set(prefs,'{holidayThemes}',(prefs->'holidayThemes') - $2::text[]), updated_at=now()
          WHERE account_id=$1 AND (prefs->'holidayThemes') ?| $2::text[]`,
        [acc, removed],
      );
    }
    return { themes: input.themes, revision: current.revision + 1 };
  });
}

export async function saveHolidayOverride(viewer: Viewer, input: z.infer<typeof holidayOverrideSchema>): Promise<void> {
  assertStaff(viewer);
  const acc = await accountId();
  const zone = await accountTimezone();
  await tx(async (db) => {
    // changeAccountSetting берёт FOR UPDATE той же строки. Пока сохраняется личный
    // выбор, администратор не сможет убрать праздник и оставить бесхозные настройки.
    await db.query('SELECT id FROM accounts WHERE id=$1 FOR SHARE', [acc]);
    const calendar = await loadCalendar(acc, db);
    if (activeTheme(calendar, zonedToday(new Date(), zone))?.id !== input.themeId) {
      throw Object.assign(new Error('Этот праздник уже не активен. Обновите страницу.'), { status: 409 });
    }
    // Закрытие окна на другом устройстве не должно сбросить уже сохранённые настройки.
    const dismiss = 'dismiss' in input;
    const preference = dismiss ? null : input.preferences;
    await db.query(
      `INSERT INTO user_ui_prefs (account_id,user_id,prefs) VALUES ($1,$2,jsonb_build_object('holidayThemes',$3::jsonb))
       ON CONFLICT (account_id,user_id) DO UPDATE SET
         prefs=jsonb_set(user_ui_prefs.prefs,'{holidayThemes}',COALESCE(user_ui_prefs.prefs->'holidayThemes','{}') || $3::jsonb),
         updated_at=now()
       WHERE NOT $4::boolean OR (user_ui_prefs.prefs->'holidayThemes'->$5::text) IS NULL`,
      [acc, viewer.userId, JSON.stringify({ [input.themeId]: preference }), dismiss, input.themeId],
    );
  });
}
