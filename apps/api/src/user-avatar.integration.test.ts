import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import sharp from 'sharp';
import { pool, runWithAccount } from './db.js';
import { assertAvatarAccess, getUserAvatar, normalizeAvatar, removeUserAvatar, saveUserAvatar } from './user-avatar.js';
import { avatarColumnsSql } from './user-avatar-meta.js';
import { listRecordViewers, listRecordVisits, touchRecordVisit } from './record-presence.js';
import type { SessionUser } from './auth/sessions.js';

it('фото переживает чтение SQL, удаляется без файлов-сирот и изолировано RLS; присутствие отдаёт его метаданные', { timeout: 60000 }, async () => {
  await runWithAccount(1, async () => {
    const db = await pool.connect();
    await db.query('BEGIN');
    try {
      const mark = `avatar-${randomUUID()}`;
      const userId = (await db.query("INSERT INTO users(account_id,login,name,role) VALUES(1,$1,'Фото','member') RETURNING id", [mark])).rows[0].id;
      const ownerId = (await db.query("INSERT INTO users(account_id,login,name,role) VALUES(1,$1,'Владелец','owner') RETURNING id", [`${mark}-owner`])).rows[0].id;
      const viewer = { userId, role: 'member' as const, isStaff: true };
      const jpeg = await normalizeAvatar(await sharp({ create: { width: 320, height: 180, channels: 3, background: '#30a040' } }).png().toBuffer());
      const saved = await saveUserAvatar(viewer, userId, jpeg, db);
      expect(saved.avatarVersion).toBe(1);
      expect(saved.avatarUrl).toMatch(new RegExp(`^/api/users/${userId}/avatar\\?v=[a-f0-9]{64}$`));
      expect(await getUserAvatar(viewer, userId, db)).toEqual(jpeg);
      const directory = (await db.query(`SELECT id,${avatarColumnsSql('users')} FROM users WHERE id=$1`, [userId])).rows[0];
      expect(directory).toEqual({ id: userId, avatarUrl: saved.avatarUrl, avatarVersion: 1 });
      expect(typeof directory.avatarVersion).toBe('number');
      await expect(assertAvatarAccess({ ...viewer, role: 'admin' }, ownerId, 'write', db)).rejects.toMatchObject({ status: 403 });
      const typeId = (await db.query('SELECT id FROM object_types WHERE account_id=1 LIMIT 1')).rows[0].id;
      const recordId = (await db.query('INSERT INTO records(account_id,object_type_id,title) VALUES(1,$1,$2) RETURNING id', [typeId, mark])).rows[0].id;
      const sessionId = (await db.query("INSERT INTO sessions(account_id,user_id,token_hash,expires_at) VALUES(1,$1,$2,now()+interval '1 day') RETURNING id", [userId, mark])).rows[0].id;
      const auth: SessionUser = { ...viewer, sessionId, accountId: 1, login: mark, name: mark };
      await touchRecordVisit(recordId, randomUUID(), auth, db);
      expect((await listRecordViewers(recordId, db)).viewers[0]).toMatchObject({ userId, avatarUrl: saved.avatarUrl, avatarVersion: 1 });
      expect((await listRecordVisits(recordId, { limit: 10 }, db)).items[0]).toMatchObject({ userId, avatarUrl: saved.avatarUrl, avatarVersion: 1 });
      expect(typeof (await listRecordViewers(recordId, db)).viewers[0]?.avatarVersion).toBe('number');
      const hashA = saved.avatarUrl!.split('v=')[1]!;
      const jpegB = await normalizeAvatar(await sharp({ create: { width: 256, height: 256, channels: 3, background: '#3040a0' } }).png().toBuffer());
      const replaced = await saveUserAvatar(viewer, userId, jpegB, db);
      expect(replaced.avatarVersion).toBe(2);
      expect(replaced.avatarUrl).not.toBe(saved.avatarUrl);
      await expect(getUserAvatar(viewer, userId, db, hashA)).rejects.toMatchObject({ status: 404 });
      expect(await getUserAvatar(viewer, userId, db, replaced.avatarUrl!.split('v=')[1]!)).toEqual(jpegB);
      const restored = await saveUserAvatar(viewer, userId, jpeg, db);
      expect(restored).toEqual({ userId, avatarUrl: saved.avatarUrl, avatarVersion: 3 });
      expect(await getUserAvatar(viewer, userId, db, hashA)).toEqual(jpeg);
      const source = await sharp({ create: { width: 600, height: 200, channels: 3, background: '#ff0000' } })
        .composite([{ input: await sharp({ create: { width: 200, height: 200, channels: 3, background: '#0000ff' } }).png().toBuffer(), left: 400, top: 0 }])
        .png().toBuffer();
      const cropped = await normalizeAvatar(source, { centerX: 1, centerY: 0.5, zoom: 2 });
      const cropSaved = await saveUserAvatar(viewer, userId, cropped, db);
      const persisted = await getUserAvatar(viewer, userId, db, cropSaved.avatarUrl!.split('v=')[1]!);
      const sample = await sharp(persisted).extract({ left: 128, top: 128, width: 1, height: 1 }).removeAlpha().raw().toBuffer();
      expect(sample[2]).toBeGreaterThan(240); expect(sample[0]).toBeLessThan(15);
      await db.query("SET LOCAL app.current_account='0'");
      expect((await db.query('SELECT avatar_data FROM users WHERE id=$1', [userId])).rows).toHaveLength(0);
      await expect(assertAvatarAccess({ ...viewer, role: 'owner' }, userId, 'read', db)).rejects.toMatchObject({ status: 404 });
      await db.query("SET LOCAL app.current_account='1'");
      const removed = await removeUserAvatar(viewer, userId, db);
      expect(removed).toEqual({ userId, avatarUrl: null, avatarVersion: 5 });
      expect((await db.query('SELECT avatar_data,avatar_hash,avatar_version FROM users WHERE id=$1', [userId])).rows[0]).toEqual({ avatar_data: null, avatar_hash: null, avatar_version: 5 });
      expect((await listRecordViewers(recordId, db)).viewers[0]).toMatchObject({ avatarUrl: null, avatarVersion: 5 });
    } finally { await db.query('ROLLBACK'); db.release(); }
  });
});
