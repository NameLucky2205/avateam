import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { bypassQuery, pool, runWithAccount } from './db.js';
import { hashPassword } from './auth/password.js';
import { getOwnProfile, patchOwnProfile } from './user-profile.js';
import { createUserWithHash, updateUser } from './users.js';

it('личные данные и размер сохраняются только своему пользователю, глобальный вход не получает неоднозначный e-mail', { timeout: 60000 }, async () => {
  const mark = `profile-${randomUUID()}`;
  const currentPassword = 'test-profile-password';
  const passwordHash = await hashPassword(currentPassword);
  const foreignAccount = (await bypassQuery('INSERT INTO accounts(name) VALUES($1) RETURNING id', [mark])).rows[0].id;
  const ownId = (await bypassQuery(`INSERT INTO users(account_id,login,name,surname,email,role,password_hash)
    VALUES(1,$1,'Старое','Имя',$2,'member',$3) RETURNING id`, [mark, `${mark}@old.test`, passwordHash])).rows[0].id;
  const foreignLogin = `${mark}@login.test`; const foreignEmail = `${mark}@foreign.test`;
  const foreignId = (await bypassQuery(`INSERT INTO users(account_id,login,name,email,role,kind,password_hash)
    VALUES($1,$2,'Чужое',$3,'member','client',$4) RETURNING id`, [foreignAccount, foreignLogin, foreignEmail, passwordHash])).rows[0].id;
  const cleanupIds: number[] = [ownId, foreignId];
  const owner = { accountId: 1, userId: ownId, login: mark };
  try {
    await runWithAccount(1, async () => {
      await expect(patchOwnProfile(owner, { email: `${mark}@new.test` })).rejects.toMatchObject({ status: 403 });
      const updated = await patchOwnProfile(owner, { name: ' Иван ', surname: ' Соколов ', email: ` ${mark.toUpperCase()}@NEW.TEST `,
        description: ' Поддержка клиентов ', phone: ' +7 900 000-00-00 ', jobTitle: ' Инженер ', department: ' ИТ ', avatarDisplaySize: 'large',
        currentPassword });
      expect(updated).toMatchObject({ id: ownId, login: mark, name: 'Иван', surname: 'Соколов', email: `${mark}@new.test`,
        description: 'Поддержка клиентов', phone: '+7 900 000-00-00', jobTitle: 'Инженер', department: 'ИТ', avatarDisplaySize: 'large' });
      expect(Object.keys(updated).sort()).toEqual(['id', 'login', 'name', 'surname', 'email', 'description', 'phone', 'jobTitle',
        'department', 'avatarDisplaySize', 'avatarUrl', 'avatarVersion', 'locale'].sort());
      expect((await pool.query('SELECT role,kind,status,avatar_display_size FROM users WHERE id=$1', [ownId])).rows[0])
        .toEqual({ role: 'member', kind: 'staff', status: 'active', avatar_display_size: 'large' });
      for (const input of [{ role: 'owner' }, { id: foreignId }, { accountId: foreignAccount }, { login: 'changed' }, { password: 'changed' }]) {
        await expect(patchOwnProfile(owner, input)).rejects.toMatchObject({ name: 'ZodError' });
      }
      for (const email of [foreignLogin, foreignEmail]) {
        await expect(patchOwnProfile(owner, { email, currentPassword })).rejects.toMatchObject({ status: 409,
          message: 'Этот e-mail уже используется для входа. Укажите другой адрес' });
      }
      expect((await getOwnProfile(owner)).email).toBe(`${mark}@new.test`);
      await expect(getOwnProfile({ accountId: 1, userId: foreignId })).rejects.toMatchObject({ status: 404 });
      await expect(patchOwnProfile({ accountId: 1, userId: foreignId }, { name: 'Подмена' })).rejects.toMatchObject({ status: 404 });
      // Старые дубликаты не мешают человеку менять описание (без пароля) или очищать адрес (с паролем).
      await bypassQuery('UPDATE users SET email=$2 WHERE id=$1', [ownId, foreignEmail]);
      expect((await patchOwnProfile(owner, { email: foreignEmail, description: 'Личный профиль' })).description).toBe('Личный профиль');
      expect((await patchOwnProfile(owner, { email: '', currentPassword })).email).toBeNull();
      // Административная карточка поддерживает те же три контактных поля.
      const created = await createUserWithHash({ login: `${mark}-admin-created`, passwordHash: 'test-only', name: 'Созданный', createMailbox: false,
        phone: '+7 100', jobTitle: 'Тестировщик', department: 'Разработка' });
      cleanupIds.push(created.id);
      expect(created).toMatchObject({ phone: '+7 100', jobTitle: 'Тестировщик', department: 'Разработка' });
      expect(created).not.toHaveProperty('avatarDisplaySize');
      expect(await updateUser(created.id, { phone: '+7 200', jobTitle: 'Инженер', department: 'Сервис' }, 'owner'))
        .toMatchObject({ phone: '+7 200', jobTitle: 'Инженер', department: 'Сервис' });
    });
    // Один и тот же новый адрес из двух аккаунтов получает ровно один профиль.
    const email = `${mark}@concurrent.test`;
    const attempts = await Promise.allSettled([
      runWithAccount(1, () => patchOwnProfile(owner, { email, currentPassword })),
      runWithAccount(foreignAccount, () => patchOwnProfile({ accountId: foreignAccount, userId: foreignId, login: foreignLogin }, { email, currentPassword })),
    ]);
    expect(attempts.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    const rejected = attempts.find(result => result.status === 'rejected');
    expect(rejected?.status === 'rejected' && rejected.reason.status).toBe(409);
    await runWithAccount(foreignAccount, async () => {
      await expect(getOwnProfile(owner)).rejects.toMatchObject({ status: 404 });
      expect((await getOwnProfile({ accountId: foreignAccount, userId: foreignId })).name).toBe('Чужое');
    });
  } finally {
    await bypassQuery('DELETE FROM auth_audit WHERE login=ANY($1::text[])', [[mark, foreignLogin]]);
    await bypassQuery('DELETE FROM users WHERE id=ANY($1::bigint[])', [cleanupIds]);
    await bypassQuery('DELETE FROM accounts WHERE id=$1', [foreignAccount]);
  }
});
