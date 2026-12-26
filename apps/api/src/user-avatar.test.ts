import { randomBytes } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import type { Db } from './db.js';
import type { Viewer } from './records.js';

vi.mock('./metamodel.js', () => ({ accountId: async () => 1 }));
const permissionRole = vi.hoisted(() => vi.fn(() => false));
vi.mock('./permission-context.js', async original => ({ ...await original<object>(), hasPermissionRole: permissionRole }));
import { assertAvatarAccess, AVATAR_STORED_MAX_BYTES, AVATAR_UPLOAD_MAX_BYTES, getUserAvatar, normalizeAvatar, removeUserAvatar, saveUserAvatar } from './user-avatar.js';
import { avatarMetadata } from './user-avatar-meta.js';

const member: Viewer = { userId: 7, role: 'member', isStaff: true };
beforeEach(() => { permissionRole.mockReturnValue(false); });
const database = (rows: Record<string, unknown>[] = [{ id: 7, role: 'member' }]) => {
  const query = vi.fn().mockResolvedValue({ rows });
  return { query, db: { query } as unknown as Db };
};

const bands = async () => sharp({ create: { width: 600, height: 200, channels: 3, background: '#00ff00' } })
  .composite([{ input: await sharp({ create: { width: 200, height: 200, channels: 3, background: '#ff0000' } }).png().toBuffer(), left: 0, top: 0 },
    { input: await sharp({ create: { width: 200, height: 200, channels: 3, background: '#0000ff' } }).png().toBuffer(), left: 400, top: 0 }]).png().toBuffer();
async function pixel(input: Buffer, x = 128, y = 128): Promise<number[]> {
  const { data, info } = await sharp(input).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const index = (y * info.width + x) * info.channels;
  return [...data.subarray(index, index + 3)];
}

describe('фото нормализуется в безопасный небольшой JPEG', () => {
  it.each(['png', 'jpeg', 'webp', 'gif'] as const)('%s превращается в статичное фото256×256 без метаданных', async format => {
    const source = await sharp({ create: { width: 500, height: 300, channels: 3, background: '#207030' } })
      .toFormat(format).toBuffer();
    const jpeg = await normalizeAvatar(source);
    const meta = await sharp(jpeg).metadata();
    expect(meta).toMatchObject({ format: 'jpeg', width: 256, height: 256 });
    expect(meta.exif).toBeUndefined();
    expect(meta.icc).toBeUndefined();
    expect(meta.pages).toBeUndefined();
    expect(jpeg.length).toBeLessThanOrEqual(AVATAR_STORED_MAX_BYTES);
  });
  it('учитывает ориентацию, удаляет EXIF и держит размер даже для шумного фото', async () => {
    const source = await sharp(randomBytes(512 * 512 * 3), { raw: { width: 512, height: 512, channels: 3 } })
      .withMetadata({ orientation: 6, exif: { IFD0: { Artist: 'private-metadata' } } }).jpeg({ quality: 100 }).toBuffer();
    const output = await normalizeAvatar(source);
    const meta = await sharp(output).metadata();
    expect(meta.orientation).toBeUndefined();
    expect(meta.exif).toBeUndefined();
    expect(meta.icc).toBeUndefined();
    expect(output.includes(Buffer.from('private-metadata'))).toBe(false);
    expect(output.length).toBeLessThanOrEqual(AVATAR_STORED_MAX_BYTES);
  });
  it('не декодирует SVG/HTML, пустой или слишком большой файл; повреждённый JPEG даёт понятную400', async () => {
    await expect(normalizeAvatar(Buffer.from('<svg onload="alert(1)"></svg>'))).rejects.toMatchObject({ status: 415 });
    await expect(normalizeAvatar(Buffer.from('<html>photo</html>'))).rejects.toMatchObject({ status: 415 });
    await expect(normalizeAvatar(Buffer.alloc(0))).rejects.toMatchObject({ status: 400 });
    await expect(normalizeAvatar(Buffer.alloc(AVATAR_UPLOAD_MAX_BYTES + 1))).rejects.toMatchObject({ status: 413 });
    await expect(normalizeAvatar(Buffer.from([0xff, 0xd8, 0xff, 0x00]))).rejects.toMatchObject({ status: 400, message: expect.stringContaining('Не удалось прочитать') });
  });
  it('ограничивает распакованные пиксели независимо от небольшого размера PNG', async () => {
    const source = await sharp({ create: { width: 5001, height: 5000, channels: 3, background: '#ffffff' } }).png().toBuffer();
    expect(source.length).toBeLessThan(AVATAR_UPLOAD_MAX_BYTES);
    await expect(normalizeAvatar(source)).rejects.toMatchObject({ status: 400 });
  });
  it('сдвигает кадр к выбранной стороне исходного фото', async () => {
    const source = await bands();
    const left = await pixel(await normalizeAvatar(source, { centerX: 0, centerY: 0.5, zoom: 1 }));
    const right = await pixel(await normalizeAvatar(source, { centerX: 1, centerY: 0.5, zoom: 1 }));
    expect(left[0]).toBeGreaterThan(240); expect(left[2]).toBeLessThan(15);
    expect(right[2]).toBeGreaterThan(240); expect(right[0]).toBeLessThan(15);
  });
  it('масштаб4 вырезает центральную четверть вместо добавления внешних полей', async () => {
    const green = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#00ff00' } }).png().toBuffer();
    const source = await sharp({ create: { width: 256, height: 256, channels: 3, background: '#ff0000' } })
      .composite([{ input: green, left: 96, top: 96 }]).png().toBuffer();
    const normal = await pixel(await normalizeAvatar(source), 5, 5);
    const zoomed = await pixel(await normalizeAvatar(source, { centerX: 0.5, centerY: 0.5, zoom: 4 }), 5, 5);
    expect(normal[0]).toBeGreaterThan(240); expect(normal[1]).toBeLessThan(15);
    expect(zoomed[1]).toBeGreaterThan(240); expect(zoomed[0]).toBeLessThan(15);
  });
  it.each([6, 8])('кадр использует координаты после поворота EXIF%s', async orientation => {
    const source = await sharp(await bands()).withMetadata({ orientation }).jpeg({ quality: 95 }).toBuffer();
    const result = await normalizeAvatar(source, { centerX: 0.5, centerY: 0, zoom: 1 });
    const top = await pixel(result);
    expect(top[orientation === 6 ? 0 : 2]).toBeGreaterThan(240);
    expect(top[orientation === 6 ? 2 : 0]).toBeLessThan(15);
    expect((await sharp(result).metadata()).orientation).toBeUndefined();
  });
});

describe('своё фото доступно всем, чужое меняется по прежним правам учётной записи', () => {
  it('участник и внешний клиент меняют своё фото, не получая права менять чужое', async () => {
    const { db } = database();
    await expect(assertAvatarAccess(member, 7, 'write', db)).resolves.toBeUndefined();
    await expect(assertAvatarAccess({ ...member, isStaff: false }, 7, 'write', db)).resolves.toBeUndefined();
    await expect(assertAvatarAccess(member, 8, 'write', db)).rejects.toMatchObject({ status: 403 });
    await expect(assertAvatarAccess({ ...member, isStaff: false }, 8, 'read', db)).rejects.toMatchObject({ status: 404 });
    await expect(assertAvatarAccess(member, 8, 'read', db)).resolves.toBeUndefined();
  });
  it('администратор меняет других администраторов, но владельца меняет только владелец', async () => {
    const admin = { ...member, role: 'admin' as const };
    await expect(assertAvatarAccess(admin, 8, 'write', database([{ id: 8, role: 'admin' }]).db)).resolves.toBeUndefined();
    await expect(assertAvatarAccess(admin, 8, 'write', database([{ id: 8, role: 'owner' }]).db)).rejects.toMatchObject({ status: 403 });
    await expect(assertAvatarAccess({ ...member, role: 'owner' }, 8, 'write', database([{ id: 8, role: 'owner' }]).db)).resolves.toBeUndefined();
  });
  it('дополнительная роль администратора сохраняет своё фото, но закрывает правку и удаление чужого', async () => {
    permissionRole.mockReturnValue(true);
    const admin = { ...member, role: 'admin' as const };
    const { db } = database([{ id: 8, role: 'member' }]);
    await expect(assertAvatarAccess(admin, 7, 'write', db)).resolves.toBeUndefined();
    await expect(assertAvatarAccess(admin, 8, 'write', db)).rejects.toMatchObject({ status: 403 });
    await expect(removeUserAvatar(admin, 8, db)).rejects.toMatchObject({ status: 403 });
    await expect(saveUserAvatar(admin, 8, Buffer.from([0xff, 0xd8, 0xff, 0x11]), db)).rejects.toMatchObject({ status: 403 });
    await expect(assertAvatarAccess({ ...member, role: 'owner' }, 8, 'write', db)).resolves.toBeUndefined();
  });
  it('отсутствующий в текущем аккаунте пользователь недоступен даже владельцу', async () => {
    const { db, query } = database([]);
    await expect(assertAvatarAccess({ ...member, role: 'owner' }, 88, 'write', db)).rejects.toMatchObject({ status: 404 });
    expect(query).toHaveBeenCalledWith(expect.stringContaining('account_id=$1 AND id=$2'), [1, 88]);
  });
  it('сохранение отдаёт только URL/версию, а удаление очищает изображение', async () => {
    const jpeg = await normalizeAvatar(await sharp({ create: { width: 8, height: 8, channels: 3, background: 'red' } }).png().toBuffer());
    const { db, query } = database();
    query.mockResolvedValueOnce({ rows: [{ id: 7 }] })
      .mockResolvedValueOnce({ rows: [{ avatar_hash: 'a'.repeat(64), avatar_version: 4 }] });
    expect(await saveUserAvatar(member, 7, jpeg, db)).toEqual({ userId: 7, avatarUrl: `/api/users/7/avatar?v=${'a'.repeat(64)}`, avatarVersion: 4 });
    expect(query.mock.calls[1]?.[1]).toEqual([1, 7, jpeg, expect.stringMatching(/^[a-f0-9]{64}$/)]);
    query.mockResolvedValueOnce({ rows: [{ id: 7 }] }).mockResolvedValueOnce({ rows: [{ avatar_version: 5 }] });
    expect(await removeUserAvatar(member, 7, db)).toEqual({ userId: 7, avatarUrl: null, avatarVersion: 5 });
    query.mockResolvedValueOnce({ rows: [{ id: 7 }] }).mockResolvedValueOnce({ rows: [{ avatar_data: null }] });
    await expect(getUserAvatar(member, 7, db)).rejects.toMatchObject({ status: 404 });
  });
  it('метаданные не принимают произвольный URL вместо хеша', () => {
    expect(avatarMetadata(7, 'https://example.test/track')).toEqual({ userId: 7, avatarUrl: null, avatarVersion: 0 });
  });
  it('URLстарого хеша не отдаёт новое фото; восстановление прежнего фото возвращает правильные байты', async () => {
    const { db, query } = database();
    const imageA = Buffer.from('image-a'); const imageB = Buffer.from('image-b');
    const hashA = 'a'.repeat(64); const hashB = 'b'.repeat(64);
    query.mockResolvedValueOnce({ rows: [{ id: 7 }] }).mockResolvedValueOnce({ rows: [{ avatar_data: imageB, avatar_hash: hashB }] });
    await expect(getUserAvatar(member, 7, db, hashA)).rejects.toMatchObject({ status: 404 });
    query.mockResolvedValueOnce({ rows: [{ id: 7 }] }).mockResolvedValueOnce({ rows: [{ avatar_data: imageB, avatar_hash: hashB }] });
    expect(await getUserAvatar(member, 7, db, hashB)).toEqual(imageB);
    query.mockResolvedValueOnce({ rows: [{ id: 7 }] }).mockResolvedValueOnce({ rows: [{ avatar_data: imageA, avatar_hash: hashA }] });
    expect(await getUserAvatar(member, 7, db, hashA)).toEqual(imageA);
    expect(query.mock.calls[1]?.[0]).toContain('SELECT avatar_data,avatar_hash');
  });
});
