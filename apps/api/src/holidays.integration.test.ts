import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { HOLIDAY_THEME_LIMIT, type HolidayTheme } from '@avateam/shared';
import { bypassQuery, pool, runWithAccount } from './db.js';
import {
  holidayCalendarSchema, holidayOverrideSchema, holidayState, saveHolidayCalendar, saveHolidayOverride,
} from './holidays.js';
import { runWithPermissionRole } from './permission-context.js';
import { getUiPrefs, patchUiPrefs } from './ui-prefs.js';

const SLOW = { timeout: 60_000 };
const theme: HolidayTheme = {
  id: randomUUID(), title: 'День компании', icon: '🎂', color: '#b02090', effect: 'symbol',
  enabled: true, startDate: '2026-03-08', endDate: '2026-03-09',
  defaults: { mode: 'festive', density: 2, wind: -1, drifts: false, shake: false, badge: '🎉', loader: 'symbol', progress: 'accent' },
};
const draft = { ...theme, id: randomUUID(), enabled: false, icon: '☃️' };

it('включённые темы не делят один день, черновики могут совпадать, календарь и оформление проверяются до записи', () => {
  const valid = (...themes: unknown[]) => holidayCalendarSchema.safeParse({ themes, revision: 0 }).success;
  expect(valid(theme, draft)).toBe(true);
  expect(valid(theme, { ...draft, enabled: true, startDate: theme.endDate })).toBe(false);
  expect(valid(theme, { ...draft, enabled: true, startDate: '2026-03-10', endDate: '2026-03-10' })).toBe(true);
  expect(valid(theme, { ...draft, id: theme.id.toUpperCase() })).toBe(false);
  expect(valid(...Array(HOLIDAY_THEME_LIMIT + 1).fill(theme))).toBe(false);
  for (const patch of [
    { startDate: '2026-02-29' }, { endDate: '2026-03-07' }, { title: '  ' }, { title: 'abc\u0000' }, { title: 'я'.repeat(81) },
    { color: 'url(any)' }, { icon: '🎉⭐' }, { icon: 'x' }, { id: 'key' }, { html: 'div' },
  ]) expect(valid({ ...theme, ...patch })).toBe(false);
  const own = { themeId: theme.id, preferences: { ...theme.defaults, badge: '👩🏽‍🚀' } };
  expect(holidayOverrideSchema.safeParse(own).success).toBe(true);
  expect(holidayOverrideSchema.safeParse({ themeId: theme.id, dismiss: true }).success).toBe(true);
  expect(holidayOverrideSchema.safeParse({ themeId: theme.id, dismiss: false }).success).toBe(false);
  expect(holidayOverrideSchema.safeParse({ ...own, dismiss: true }).success).toBe(false);
  expect(holidayOverrideSchema.safeParse({ themeId: theme.id, dismiss: true, userId: 7 }).success).toBe(false);
  expect(holidayOverrideSchema.safeParse({ ...own, userId: 7 }).success).toBe(false);
  for (const patch of [{ density: 5 }, { wind: 0.5 }, { badge: 'text' }, { loader: 'custom' }, { mode: 'other' }]) {
    expect(holidayOverrideSchema.safeParse({ ...own, preferences: { ...own.preferences, ...patch } }).success).toBe(false);
  }
});

it('организация задаёт расписание в своём поясе, сотрудник меняет только своё оформление', SLOW, async () => {
  const mark = `holiday-${randomUUID()}`;
  const [{ id: acc }, { id: other }] = (await bypassQuery(
    "INSERT INTO accounts(name,timezone) VALUES($1,'Asia/Yakutsk'),($2,'Asia/Yakutsk') RETURNING id",
    [mark, mark + '-other'],
  )).rows;
  try {
    const [admin, member, foreign] = (await bypassQuery(
      `INSERT INTO users(account_id,login,name,role)
       VALUES($1,$3,'Администратор','admin'),($1,$4,'Участник','member'),($2,$5,'Коллега','admin')
       RETURNING id AS "userId",role,is_staff AS "isStaff"`, [acc, other, mark, mark + '-member', mark + '-other'],
    )).rows;
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-03-07T15:00:00Z'));
    const calendar = { revision: 0, themes: [theme, draft] };
    const own = { themeId: theme.id, preferences: { ...theme.defaults, badge: '🎩' } };
    const dismiss = { themeId: theme.id, dismiss: true } as const;
    await runWithAccount(acc, async () => {
      await expect(holidayState({ ...member, isStaff: false })).rejects.toMatchObject({ status: 403 });
      await expect(saveHolidayCalendar(member, calendar)).rejects.toMatchObject({ status: 403 });
      await runWithPermissionRole(admin.userId, async () => {
        const writes = await Promise.allSettled([saveHolidayCalendar(admin, calendar), saveHolidayCalendar(admin, calendar)]);
        expect(writes.filter((write) => write.status === 'fulfilled')).toHaveLength(1);
        expect(writes.find((write) => write.status === 'rejected')).toMatchObject({ reason: { status: 409 } });
        expect((await pool.query("SELECT actor_id FROM permission_audit WHERE account_id=$1 AND event='settings.changed'", [acc])).rows)
          .toEqual([{ actor_id: admin.userId }]);
      });

      expect(await holidayState(admin)).toMatchObject({ canManage: true, revision: 1, themes: calendar.themes });
      expect(await holidayState(member)).toMatchObject({
        today: '2026-03-08', timeZone: 'Asia/Yakutsk', active: theme, themes: [], canManage: false, preferences: null, welcomeSeen: false,
      });
      await expect(saveHolidayOverride({ ...member, isStaff: false }, dismiss)).rejects.toMatchObject({ status: 403 });
      await expect(saveHolidayOverride(member, { ...dismiss, themeId: draft.id })).rejects.toMatchObject({ status: 409 });
      await saveHolidayOverride(member, dismiss);
      expect(await holidayState(member)).toMatchObject({ preferences: null, badges: {}, welcomeSeen: true });
      expect(await holidayState(admin)).toMatchObject({ preferences: null, badges: {}, welcomeSeen: false });
      expect(await getUiPrefs(member.userId)).toEqual({});
      await expect(saveHolidayOverride(member, { ...own, themeId: draft.id })).rejects.toMatchObject({ status: 409 });
      await expect(patchUiPrefs(member.userId, { holidayThemes: {} })).rejects.toMatchObject({ status: 400 });
      await patchUiPrefs(member.userId, { theme: 'dark' });
      await saveHolidayOverride(member, own);
      // Позднее закрытие первого окна во второй вкладке не стирает выбор.
      await saveHolidayOverride(member, dismiss);
      expect(await patchUiPrefs(member.userId, { teamId: 22 })).toEqual({ theme: 'dark', teamId: 22 });
      expect(await holidayState(member)).toMatchObject({ preferences: own.preferences, welcomeSeen: true });
      expect(await holidayState(admin)).toMatchObject({ preferences: null, badges: { [member.userId]: '🎩' } });
      await runWithAccount(other, async () => {
        expect(await holidayState(foreign)).toMatchObject({ active: null, welcomeSeen: true });
        await saveHolidayCalendar(foreign, calendar);
        expect(await holidayState(foreign)).toMatchObject({ badges: {}, welcomeSeen: false });
        await saveHolidayOverride(foreign, own);
        expect(await holidayState(foreign)).toMatchObject({ preferences: own.preferences, welcomeSeen: true });
      });
      await saveHolidayOverride(member, { ...own, preferences: { ...own.preferences, mode: 'off' } });
      expect((await holidayState(admin)).badges).toEqual({ [member.userId]: '' });
      await saveHolidayOverride(member, { ...own, preferences: null });
      expect(await holidayState(member)).toMatchObject({ preferences: null, badges: {}, welcomeSeen: true });
      expect((await holidayState(admin)).badges).toEqual({});

      vi.setSystemTime(new Date('2026-03-09T14:59:59Z'));
      await saveHolidayOverride(admin, dismiss);
      await saveHolidayOverride(member, own);
      await saveHolidayCalendar(admin, { revision: 1, themes: [] });
      await saveHolidayCalendar(admin, { ...calendar, revision: 2 });
      expect(await holidayState(member)).toMatchObject({ preferences: null, welcomeSeen: false });
      expect((await holidayState(admin)).welcomeSeen).toBe(false);
      expect(await getUiPrefs(member.userId)).toEqual({ theme: 'dark', teamId: 22 });
      vi.setSystemTime(new Date('2026-03-09T15:00:00Z'));
      expect((await holidayState(member)).active).toBeNull();
      await expect(saveHolidayOverride(member, own)).rejects.toMatchObject({ status: 409 });

      const role = (await pool.query("INSERT INTO permission_roles(account_id,key,name) VALUES($1,'custom','Роль') RETURNING id", [acc])).rows[0];
      await pool.query('UPDATE users SET permission_role_id=$1 WHERE id=$2', [role.id, admin.userId]);
      await runWithPermissionRole(admin.userId, async () => {
        expect(await holidayState(admin)).toMatchObject({ canManage: false, themes: [] });
        await expect(saveHolidayCalendar(admin, { ...calendar, revision: 3 })).rejects.toMatchObject({ status: 403 });
      });
    });
  } finally {
    vi.useRealTimers();
    await bypassQuery('DELETE FROM users WHERE account_id=ANY($1::bigint[])', [[acc, other]]);
    await bypassQuery('DELETE FROM accounts WHERE id=ANY($1::bigint[])', [[acc, other]]);
  }
});
