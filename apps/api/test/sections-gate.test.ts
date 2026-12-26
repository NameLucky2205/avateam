import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import type { Request, Response } from 'express';
import { sectionOfApiPath, normalizeSections } from '@avateam/shared';
import { pool } from '../src/db.js';
import { sectionsOfUser, sectionAllowed, sectionGate } from '../src/sections.js';

/**
 * Ограничение доступа по разделам.
 *
 * Регресс: колонка users.sections существовала и принималась через API правки
 * пользователя, но её не читал НИКТО — ни сервер, ни интерфейс. Администратор
 * «закрывал» сотруднику почту, а тот открывал её как ни в чём не бывало.
 *
 * Теперь раздел закрывается на маршрутах. Спрятанный пункт меню — это не
 * ограничение доступа, поэтому проверяем именно гейт.
 */
const MARK = `SECT-${Date.now()}`;

let accountId: number;
let memberId: number;
let ownerId: number;

/** Минимальные req/res для прогона middleware без поднятия сервера. */
function fakeReq(path: string, userId: number): Request {
  return { path, auth: { userId } } as unknown as Request;
}

interface Captured { status?: number; body?: unknown; passed: boolean }

async function run(path: string, userId: number): Promise<Captured> {
  const out: Captured = { passed: false };
  const res = {
    status(code: number) { out.status = code; return this; },
    json(body: unknown) { out.body = body; return this; },
  } as unknown as Response;
  await sectionGate(fakeReq(path, userId), res, () => { out.passed = true; });
  return out;
}

beforeAll(async () => {
  accountId = (await pool.query('SELECT id FROM accounts ORDER BY id LIMIT 1')).rows[0].id;
  ownerId = (await pool.query("SELECT id FROM users WHERE role = 'owner' ORDER BY id LIMIT 1")).rows[0].id;

  memberId = (await pool.query(
    `INSERT INTO users (account_id, login, name, surname, role, kind, status, password_hash, sections)
     VALUES ($1, $2, 'Ограниченный', 'Сотрудник', 'member', 'staff', 'active', 'x', $3::jsonb)
     RETURNING id`,
    [accountId, `${MARK}-member`.toLowerCase(), JSON.stringify(['overview', 'chronicle'])]
  )).rows[0].id;
});

afterAll(async () => {
  await pool.query('DELETE FROM users WHERE id = $1', [memberId]);
  await pool.query('UPDATE users SET sections = NULL WHERE id = $1', [ownerId]);
});

describe('разбор пути в раздел', () => {
  it('находит раздел по префиксу', () => {
    expect(sectionOfApiPath('/mail/threads')).toBe('mail');
    expect(sectionOfApiPath('/calendar')).toBe('calendar');
    expect(sectionOfApiPath('/report-subscriptions/4')).toBe('reports');
  });

  it('общие маршруты разделам не принадлежат', () => {
    // Записи, справочники и поиск нужны в любом разделе — их гейт не трогает.
    for (const p of ['/records', '/object-types', '/search', '/notifications', '/users', '/gantt/links']) {
      expect(sectionOfApiPath(p)).toBeNull();
    }
  });

  it('префикс не цепляет соседа по имени', () => {
    // «/mail» не должен закрывать «/mailboxes»: это разные вещи.
    expect(sectionOfApiPath('/mailboxes')).toBeNull();
  });

  it('чужие ключи в наборе отбрасываются, а не открывают всё', () => {
    expect(normalizeSections(['mail', 'такого-нет'])).toEqual(['mail']);
    expect(normalizeSections(['такого-нет'])).toEqual([]);
  });
});

describe('гейт разделов', () => {
  it('открытый раздел пропускает', async () => {
    const res = await run('/overview', memberId);
    expect(res.passed).toBe(true);
    expect(res.status).toBeUndefined();
  });

  it('закрытый раздел отдаёт 403, а не пускает молча', async () => {
    for (const path of ['/mail/threads', '/calendar/accounts', '/reports', '/boards']) {
      const res = await run(path, memberId);
      expect(res.passed, path).toBe(false);
      expect(res.status, path).toBe(403);
    }
  });

  it('общий маршрут проходит и при урезанном наборе', async () => {
    const res = await run('/records', memberId);
    expect(res.passed).toBe(true);
  });

  it('владельца разделы не ограничивают даже с набором в БД', async () => {
    // Владелец обязан оставаться в состоянии управлять аккаунтом: иначе он
    // способен запереть сам себя, и чинить это будет некому.
    await pool.query(`UPDATE users SET sections = '["overview"]'::jsonb WHERE id = $1`, [ownerId]);
    expect(await sectionsOfUser(ownerId)).toBeNull();
    expect((await run('/mail/threads', ownerId)).passed).toBe(true);
  });

  it('набор пользователя нормализуется при чтении', async () => {
    expect(await sectionsOfUser(memberId)).toEqual(['overview', 'chronicle']);
    expect(sectionAllowed(null, 'mail')).toBe(true);
    expect(sectionAllowed(['overview'], 'mail')).toBe(false);
  });
});
