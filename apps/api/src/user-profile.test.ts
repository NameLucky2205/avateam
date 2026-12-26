import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { Db } from './db.js';
import { hashPassword } from './auth/password.js';
import { getOwnProfile, ownProfilePatchSchema, patchOwnProfile } from './user-profile.js';

const owner = { accountId: 3, userId: 7, sessionId: 42, login: 'unchanged' };
const profile = { id: 7, login: 'unchanged', name: 'Иван', surname: 'Соколов', email: 'old@example.test',
  description: '', phone: '', jobTitle: '', department: '', avatarDisplaySize: 'normal', avatarUrl: null, avatarVersion: 0, locale: null };
const meta = { ip: '198.51.100.5', userAgent: 'Vitest/1.0' };
const VALID_PASSWORD = 'correct-horse-password';
let passwordHash = '';

beforeAll(async () => {
  passwordHash = await hashPassword(VALID_PASSWORD);
});

const database = () => {
  const query = vi.fn();
  return { query, db: { query } as unknown as Db };
};

describe('личный профиль принимает только ограниченный набор личных данных', () => {
  it('обрезает пробелы, нормализует e-mail и сохраняет контакты и личный размер', () => {
    expect(ownProfilePatchSchema.parse({ name: ' Иван ', surname: ' Соколов ', email: ' A@EXAMPLE.TEST ',
      description: ' Работа ', phone: ' +7 900 ', jobTitle: ' Инженер ', department: ' Разработка ', avatarDisplaySize: 'large' }))
      .toEqual({ name: 'Иван', surname: 'Соколов', email: 'a@example.test', description: 'Работа', phone: '+7 900',
        jobTitle: 'Инженер', department: 'Разработка', avatarDisplaySize: 'large' });
    expect(ownProfilePatchSchema.parse({ email: ' ' })).toEqual({ email: null });
    expect(ownProfilePatchSchema.parse({ locale: 'en' })).toEqual({ locale: 'en' });
    expect(ownProfilePatchSchema.parse({ locale: null })).toEqual({ locale: null });
    expect(ownProfilePatchSchema.parse({ email: 'a@example.test', currentPassword: 'secret' }))
      .toEqual({ email: 'a@example.test', currentPassword: 'secret' });
  });
  it('не принимает идентификаторы, роли, доступ, пароль или логин', () => {
    for (const key of ['id', 'userId', 'accountId', 'login', 'role', 'kind', 'status', 'password', 'sections', 'agent', 'avatarUrl']) {
      expect(ownProfilePatchSchema.safeParse({ name: 'Имя', [key]: 'owner' }).success).toBe(false);
    }
    for (const input of [{}, { currentPassword: 'only-password' }, { name: ' ' }, { email: 'not-an-email' }, { name: 'n'.repeat(101) },
      { surname: 's'.repeat(101) }, { phone: 'p'.repeat(51) }, { jobTitle: 'j'.repeat(201) }, { department: 'd'.repeat(201) },
      { description: 'd'.repeat(2001) }, { avatarDisplaySize: 'huge' }, { locale: 'de' }, { email: undefined }]) {
      expect(ownProfilePatchSchema.safeParse(input).success).toBe(false);
    }
  });
  it('читает собственную запись в аккаунте и отдаёт только DTO, без служебных полей', async () => {
    const { query, db } = database();
    query.mockResolvedValue({ rows: [{ ...profile, role: 'owner', password_hash: 'secret', avatar_data: Buffer.from('image') }] });
    expect(await getOwnProfile(owner, db)).toEqual(profile);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('u.account_id=$1 AND u.id=$2'), [3, 7]);
  });
  it('правит только поля профиля у владельца сессии без пароля и обновляет подпись его почтового ящика', async () => {
    const { query, db } = database(); const identity = database();
    query.mockResolvedValueOnce({ rows: [{ ...profile, password_hash: passwordHash }] }).mockResolvedValueOnce({ rows: [{ id: 7 }] })
      .mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [{ ...profile, name: 'Олег', phone: '+7', jobTitle: 'Врач', department: 'Сервис', avatarDisplaySize: 'small' }] });
    const result = await patchOwnProfile(owner, { name: ' Олег ', phone: '+7', jobTitle: 'Врач', department: 'Сервис', avatarDisplaySize: 'small' }, db, identity.db, meta);
    expect(result.name).toBe('Олег');
    expect(query.mock.calls[1]?.[0]).toContain('name=$1,phone=$2,job_title=$3,department=$4,avatar_display_size=$5');
    expect(query.mock.calls[1]?.[1]).toEqual(['Олег', '+7', 'Врач', 'Сервис', 'small', 3, 7]);
    expect(query.mock.calls[2]?.[1]).toEqual([3, 7, 'Олег Соколов']);
    expect(identity.query).not.toHaveBeenCalled();
  });
  it('смена e-mail без currentPassword возвращает 403 без изменений и отзыва сессий (#287)', async () => {
    const { query, db } = database(); const identity = database();
    query.mockResolvedValueOnce({ rows: [{ ...profile, password_hash: passwordHash }] });
    await expect(patchOwnProfile(owner, { email: 'new@example.test' }, db, identity.db, meta)).rejects.toMatchObject({
      status: 403, message: 'Для смены e-mail введите текущий пароль',
    });
    expect(query.mock.calls.some(call => String(call[0]).startsWith('UPDATE'))).toBe(false);
    expect(identity.query).not.toHaveBeenCalled();
  });
  it('смена e-mail с неверным currentPassword возвращает 403 и пишет аудит без пароля (#287)', async () => {
    const { query, db } = database(); const identity = database();
    query.mockResolvedValueOnce({ rows: [{ ...profile, password_hash: passwordHash }] });
    identity.query.mockResolvedValue({ rows: [] });
    await expect(patchOwnProfile(owner, { email: 'new@example.test', currentPassword: 'wrong-password' }, db, identity.db, meta)).rejects.toMatchObject({
      status: 403, message: 'Неверный текущий пароль',
    });
    expect(query.mock.calls.some(call => String(call[0]).startsWith('UPDATE'))).toBe(false);
    expect(identity.query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO auth_audit'),
      [3, 'unchanged', '198.51.100.5', 'email_change_failed', 'Vitest/1.0', JSON.stringify({ userId: 7 })],
    );
    expect(JSON.stringify(identity.query.mock.calls)).not.toContain('wrong-password');
  });
  it('смена e-mail с верным currentPassword проверяет уникальность, отзывает другие сессии и пишет аудит (#287)', async () => {
    const { query, db } = database(); const identity = database();
    query.mockResolvedValueOnce({ rows: [{ ...profile, password_hash: passwordHash }] }).mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ id: 7 }] }).mockResolvedValueOnce({ rows: [{ ...profile, email: 'new@example.test' }] });
    identity.query
      .mockResolvedValueOnce({ rows: [{ taken: false }] })
      .mockResolvedValueOnce({ rows: [], rowCount: 2 })
      .mockResolvedValueOnce({ rows: [] });
    const updated = await patchOwnProfile(owner, { email: ' NEW@EXAMPLE.TEST ', currentPassword: VALID_PASSWORD }, db, identity.db, meta);
    expect(updated.email).toBe('new@example.test');
    expect(query.mock.calls[1]?.[0]).toContain('pg_advisory_xact_lock');
    expect(query.mock.calls[1]?.[1]).toEqual(['user-profile-email:new@example.test']);
    expect(identity.query).toHaveBeenNthCalledWith(1, expect.stringContaining('SELECT EXISTS'), ['new@example.test', 3, 7]);
    expect(identity.query).toHaveBeenNthCalledWith(2, 'DELETE FROM sessions WHERE account_id=$1 AND user_id=$2 AND id<>$3', [3, 7, 42]);
    expect(identity.query).toHaveBeenNthCalledWith(
      3,
      expect.stringContaining('INSERT INTO auth_audit'),
      [3, 'unchanged', '198.51.100.5', 'email_changed', 'Vitest/1.0',
        JSON.stringify({ userId: 7, from: 'ol***@example.test', to: 'ne***@example.test', revokedSessions: 2 })],
    );
    expect(JSON.stringify(identity.query.mock.calls)).not.toContain(VALID_PASSWORD);
  });
  it('занятый адрес другого аккаунта даёт общую 409 без идентификаторов и изменений', async () => {
    const { query, db } = database(); const identity = database();
    query.mockResolvedValueOnce({ rows: [{ ...profile, password_hash: passwordHash }] }).mockResolvedValueOnce({ rows: [] });
    identity.query.mockResolvedValue({ rows: [{ taken: true }] });
    await expect(patchOwnProfile(owner, { email: 'other@example.test', currentPassword: VALID_PASSWORD }, db, identity.db, meta)).rejects.toMatchObject({
      status: 409, message: 'Этот e-mail уже используется для входа. Укажите другой адрес',
    });
    expect(query.mock.calls.some(call => String(call[0]).startsWith('UPDATE'))).toBe(false);
    expect(identity.query.mock.calls.some(call => String(call[0]).startsWith('DELETE FROM sessions'))).toBe(false);
  });
  it('разрешает редактировать прежний адрес без пароля и очищать e-mail с текущим паролем', async () => {
    {
      const { query, db } = database(); const identity = database();
      query.mockResolvedValueOnce({ rows: [{ ...profile, password_hash: passwordHash }] }).mockResolvedValueOnce({ rows: [{ id: 7 }] })
        .mockResolvedValueOnce({ rows: [{ ...profile, email: profile.email }] });
      const updated = await patchOwnProfile(owner, { email: ' OLD@EXAMPLE.TEST ' }, db, identity.db, meta);
      expect(updated.email).toBe(profile.email);
      expect(identity.query).not.toHaveBeenCalled();
    }
    {
      const { query, db } = database(); const identity = database();
      query.mockResolvedValueOnce({ rows: [{ ...profile, password_hash: passwordHash }] }).mockResolvedValueOnce({ rows: [{ id: 7 }] })
        .mockResolvedValueOnce({ rows: [{ ...profile, email: null }] });
      identity.query
        .mockResolvedValueOnce({ rows: [], rowCount: 1 })
        .mockResolvedValueOnce({ rows: [] });
      const updated = await patchOwnProfile(owner, { email: '', currentPassword: VALID_PASSWORD }, db, identity.db, meta);
      expect(updated.email).toBeNull();
      expect(identity.query).toHaveBeenNthCalledWith(1, 'DELETE FROM sessions WHERE account_id=$1 AND user_id=$2 AND id<>$3', [3, 7, 42]);
    }
  });
  it('сохраняет и сбрасывает личный язык интерфейса (locale) без пароля', async () => {
    const { query, db } = database(); const identity = database();
    query.mockResolvedValueOnce({ rows: [{ ...profile, password_hash: passwordHash }] })
      .mockResolvedValueOnce({ rows: [{ id: 7 }] })
      .mockResolvedValueOnce({ rows: [{ ...profile, locale: 'en' }] });
    const updated = await patchOwnProfile(owner, { locale: 'en' }, db, identity.db, meta);
    expect(updated.locale).toBe('en');
    expect(query.mock.calls[1]?.[0]).toContain('locale=$1');
    expect(query.mock.calls[1]?.[1]).toEqual(['en', 3, 7]);
    expect(identity.query).not.toHaveBeenCalled();
  });
  it('отсутствующий собственный профиль не создаёт запись и не запускает глобальный поиск', async () => {
    const { query, db } = database(); const identity = database(); query.mockResolvedValue({ rows: [] });
    await expect(getOwnProfile(owner, db)).rejects.toMatchObject({ status: 404 });
    await expect(patchOwnProfile(owner, { email: 'new@example.test', currentPassword: VALID_PASSWORD }, db, identity.db, meta)).rejects.toMatchObject({ status: 404 });
    expect(identity.query).not.toHaveBeenCalled();
  });
});
