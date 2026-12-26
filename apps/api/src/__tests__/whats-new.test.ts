import { describe, expect, it } from 'vitest';
import { bypassConnect } from '../db.js';
import type { ChangeEntry } from '../changelog/entries.js';
import { syncChangelogIn } from '../changelog/sync.js';
import { changelogHistory, markChangelogSeen, whatsNew } from '../changelog/model.js';

/**
 * «Что нового» на живой базе (CI): одна транзакция, в конце ROLLBACK. now()
 * внутри транзакции постоянен, поэтому «раньше» и «позже» задаются сдвигом
 * отметок времени вручную.
 */
const entry = (slug: string, kind: 'new' | 'fix', roles: ChangeEntry['roles'] = []): ChangeEntry =>
  ({ slug, section: 'Почта', kind, text: `Запись ${slug}`, roles, release: null });

describe('«Что нового»: выкладка, версия по порогу, что видел сотрудник', () => {
  it('копит обновления, выпускает версию на пятой новинке, окно — не чаще раза в сутки', async () => {
    const c = await bypassConnect();
    try {
      await c.query('BEGIN');
      const tag = `wn-${Date.now()}`;
      const user = Number((await c.query(
        "INSERT INTO users(account_id, login, name) VALUES (1, $1, 'Test') RETURNING id", [tag],
      )).rows[0].id);
      const viewer = { userId: user, role: 'member' as const, isStaff: true };
      // Сотрудник смотрел «Что нового» час назад.
      await c.query("UPDATE users SET changelog_seen_at = now() - interval '1 hour' WHERE id = $1", [user]);
      const base = (await c.query(
        "SELECT version FROM app_releases ORDER BY released_at DESC LIMIT 1",
      )).rows[0].version as string;

      // Четыре новинки — обновление, версия прежняя; окно откроется само.
      // Две записи о прошлой версии ложатся сразу в неё: в порог не идут,
      // окно о них молчит, видны они в «О программе».
      const four = [1, 2, 3, 4].map((i) => entry(`${tag}-n${i}`, 'new'));
      const past = [1, 2].map((i) => ({ ...entry(`${tag}-p${i}`, 'new'), release: { version: '0.0.0', date: '2026-06-28' } }));
      expect(await syncChangelogIn(c, [...four, ...past], base)).toEqual({ added: 4, issued: null });
      let state = await whatsNew(viewer, c);
      expect(state.entries.map((e) => e.slug).sort()).toEqual(four.map((e) => e.slug).sort());
      expect(state.newReleases).toEqual([]);
      expect(state.autoOpen).toBe(true);
      const pastRelease = (await changelogHistory(viewer, c)).releases.find((r) => r.version === '0.0.0');
      expect(pastRelease?.releasedAt.slice(0, 10)).toBe('2026-06-28');
      expect(pastRelease?.entries.map((e) => e.slug).sort()).toEqual(past.map((e) => e.slug).sort());
      // Ни разу не смотревший, пока текущая — ещё версия до окна (свежая база):
      // прошлое ему не подаётся как новинки — только обновления после неё.
      const never = Number((await c.query(
        "INSERT INTO users(account_id, login, name, changelog_seen_at) VALUES (1, $1, 'Never', NULL) RETURNING id", [`${tag}-never`],
      )).rows[0].id);
      const neverState = await whatsNew({ userId: never, role: 'member', isStaff: true }, c);
      expect(neverState.entries.map((e) => e.slug).sort()).toEqual(four.map((e) => e.slug).sort());
      expect(neverState.newReleases).toEqual([]);

      // Повторный старт без выкладки ничего не меняет; правка текста — обновляет.
      expect(await syncChangelogIn(c, [{ ...four[0]!, text: 'Исправленный текст' }, ...four.slice(1)], base))
        .toEqual({ added: 0, issued: null });
      expect((await whatsNew(viewer, c)).entries.find((e) => e.slug === four[0]!.slug)?.text).toBe('Исправленный текст');

      // Пятая новинка — порция набралась: новая версия, в неё вошли все пять.
      const fifth = entry(`${tag}-n5`, 'new');
      const { issued } = await syncChangelogIn(c, [...four, fifth], base);
      expect(issued).not.toBeNull();
      state = await whatsNew(viewer, c);
      expect(state.current?.version).toBe(issued);
      expect(state.newReleases.map((r) => r.version)).toEqual([issued]);
      expect(state.entries.every((e) => e.version === issued)).toBe(true);

      // Посмотрел (окно открылось само) — невиденного нет.
      await markChangelogSeen(viewer, state.asOf, true, c);
      state = await whatsNew(viewer, c);
      expect(state.entries).toEqual([]);
      expect(state.autoOpen).toBe(false);

      // Позже вышли одни исправления и запись только для владельца:
      // окно само не открывается (исправления и сутки не прошли), владельцево не видно.
      const fixes = [entry(`${tag}-f1`, 'fix'), entry(`${tag}-f2`, 'fix'), entry(`${tag}-owner`, 'new', ['owner'])];
      await syncChangelogIn(c, [...four, fifth, ...fixes], issued!);
      // Сдвигаем только новые записи этой «выкладки»; записи о прошлой версии
      // остаются в её дне, пять новинок — в прошлой выкладке.
      await c.query("UPDATE app_changes SET deployed_at = now() + interval '1 minute' WHERE slug = ANY($1::text[])",
        [fixes.map((e) => e.slug)]);
      await c.query("UPDATE app_changes SET deployed_at = now() - interval '2 hours' WHERE slug = ANY($1::text[])",
        [[...four, fifth].map((e) => e.slug)]);
      state = await whatsNew(viewer, c);
      expect(state.entries.map((e) => e.slug).sort()).toEqual([`${tag}-f1`, `${tag}-f2`]);
      expect(state.autoOpen).toBe(false);
      const owner = await whatsNew({ ...viewer, role: 'owner' }, c);
      expect(owner.entries.map((e) => e.slug)).toContain(`${tag}-owner`);

      // «Все версии»: версия с пятью записями, после неё — обновления.
      const history = await changelogHistory(viewer, c);
      expect(history.releases.find((r) => r.version === issued)?.entries).toHaveLength(5);
      expect(history.pending.map((e) => e.slug).sort()).toEqual([`${tag}-f1`, `${tag}-f2`]);

      // Клиенту кабинета окно не показывается.
      expect((await whatsNew({ ...viewer, isStaff: false }, c)).entries).toEqual([]);

      // Тему подняли в package.json — выходит именно она, в неё входит накопленное.
      const theme = `${Number(issued!.split('.')[0])}.${Number(issued!.split('.')[1]) + 1}.0`;
      expect((await syncChangelogIn(c, [], theme)).issued).toBe(theme);
      expect((await c.query('SELECT count(*)::int AS n FROM app_changes WHERE release_version IS NULL')).rows[0].n).toBe(0);

      // Новый сотрудник старые версии не получает: отметка — момент заведения,
      // ему видно только выложенное после (здесь — сдвинутые на минуту вперёд исправления).
      const fresh = Number((await c.query(
        "INSERT INTO users(account_id, login, name) VALUES (1, $1, 'New') RETURNING id", [`${tag}-new`],
      )).rows[0].id);
      const freshState = await whatsNew({ userId: fresh, role: 'member', isStaff: true }, c);
      expect(freshState.entries.map((e) => e.slug).sort()).toEqual([`${tag}-f1`, `${tag}-f2`]);
      expect(freshState.newReleases).toEqual([]);
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  }, 60_000);
});
