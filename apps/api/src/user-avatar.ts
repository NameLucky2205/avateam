import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { pool, type Db } from './db.js';
import { accountId } from './metamodel.js';
import { assertMayManageUser } from './users.js';
import type { Viewer } from './records.js';
import { sniffImageMime } from './files/image-type.js';
import { avatarMetadata } from './user-avatar-meta.js';
import { hasPermissionRole } from './permission-context.js';
import { getAvatarCropRect, type AvatarCrop } from '@avateam/shared';

export const AVATAR_UPLOAD_MAX_BYTES = 5 * 1024 * 1024;
export const AVATAR_STORED_MAX_BYTES = 64 * 1024;
export const AVATAR_MAX_PIXELS = 25_000_000;
let decoding = 0;
const error = (status: number, message: string) => Object.assign(new Error(message), { status });

/** Права проверяются до чтения тела и ещё раз перед сохранением после декодирования. */
export async function assertAvatarAccess(viewer: Viewer, userId: number, mode: 'read' | 'write', db: Db = pool): Promise<void> {
  const acc = await accountId();
  const target = (await db.query('SELECT id FROM users WHERE account_id=$1 AND id=$2', [acc, userId])).rows[0];
  if (!target) throw error(404, 'Пользователь не найден');
  if (viewer.userId === userId) return;
  if (mode === 'read') {
    if (!viewer.isStaff) throw error(404, 'Фото недоступно');
    return;
  }
  if (!['owner', 'admin'].includes(viewer.role)) throw error(403, 'Можно менять только своё фото');
  // Та же граница, что у requireRole(owner,admin): дополнительная роль не даёт
  // обходить запрет управления учётками через отдельный маршрут фотографии.
  if (viewer.role !== 'owner' && hasPermissionRole()) {
    throw error(403, 'Дополнительная роль не разрешает управление настройками и правами');
  }
  await assertMayManageUser(viewer.role, userId, db);
}

/** Первую страницу GIF/WebP превращаем в статичное фото; EXIF и прочие метаданные удаляются. */
export async function normalizeAvatar(input: Buffer, crop?: AvatarCrop): Promise<Buffer> {
  if (!Buffer.isBuffer(input) || input.length === 0) throw error(400, 'Выберите непустой файл с фотографией');
  if (input.length > AVATAR_UPLOAD_MAX_BYTES) throw error(413, 'Фото должно быть не больше 5 МБ');
  if (!sniffImageMime(input)) throw error(415, 'Загрузите фото в формате JPEG, PNG, GIF или WebP');
  // Лимит пикселей ограничивает один декодер, число одновременных декодеров — весь процесс.
  if (decoding >= 2) throw error(429, 'Сейчас обрабатываются другие фото. Повторите через несколько секунд');
  decoding += 1;
  try {
    const image = sharp(input, { failOn: 'warning', limitInputPixels: AVATAR_MAX_PIXELS, pages: 1 });
    let pipeline = image.autoOrient();
    if (crop) {
      const metadata = await image.metadata();
      const rect = getAvatarCropRect(metadata.autoOrient.width, metadata.autoOrient.height, crop);
      pipeline = image.autoOrient().extract(rect);
    }
    const { data, info } = await pipeline.resize(256, 256, { fit: 'cover', position: 'centre' }).flatten({ background: '#ffffff' })
      .toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
    for (const quality of [80, 65, 45]) {
      const jpeg = await sharp(data, { raw: { width: info.width, height: info.height, channels: info.channels } })
        .jpeg({ quality, chromaSubsampling: '4:2:0' }).toBuffer();
      if (jpeg.length <= AVATAR_STORED_MAX_BYTES) return jpeg;
    }
    throw error(400, 'Не удалось уменьшить фото. Попробуйте другое изображение');
  } catch (err) {
    if ((err as { status?: number }).status) throw err;
    throw error(400, 'Не удалось прочитать фото. Проверьте файл или выберите другое изображение');
  } finally { decoding -= 1; }
}

export async function saveUserAvatar(viewer: Viewer, userId: number, jpeg: Buffer, db: Db = pool) {
  await assertAvatarAccess(viewer, userId, 'write', db);
  if (!jpeg.length || jpeg.length > AVATAR_STORED_MAX_BYTES || sniffImageMime(jpeg) !== 'image/jpeg') {
    throw error(400, 'Фото не прошло обработку');
  }
  const hash = createHash('sha256').update(jpeg).digest('hex');
  const row = (await db.query(`UPDATE users SET avatar_data=$3,avatar_hash=$4,avatar_version=avatar_version+1
    WHERE account_id=$1 AND id=$2 RETURNING avatar_hash,avatar_version`, [await accountId(), userId, jpeg, hash])).rows[0];
  if (!row) throw error(404, 'Пользователь не найден');
  return avatarMetadata(userId, row.avatar_hash, row.avatar_version);
}

export async function removeUserAvatar(viewer: Viewer, userId: number, db: Db = pool) {
  await assertAvatarAccess(viewer, userId, 'write', db);
  const row = (await db.query(`UPDATE users SET avatar_version=avatar_version+CASE WHEN avatar_data IS NULL THEN 0 ELSE 1 END,
    avatar_data=NULL,avatar_hash=NULL WHERE account_id=$1 AND id=$2 RETURNING avatar_version`, [await accountId(), userId])).rows[0];
  if (!row) throw error(404, 'Пользователь не найден');
  return avatarMetadata(userId, null, row.avatar_version);
}

export async function getUserAvatar(viewer: Viewer, userId: number, db: Db = pool, requestedHash?: string): Promise<Buffer> {
  await assertAvatarAccess(viewer, userId, 'read', db);
  // Хеш и байты читаются одним снимком: старый URL не должен получить новое фото
  // и сохранить его в клиентском кэше под прежним хешем.
  const row = (await db.query('SELECT avatar_data,avatar_hash FROM users WHERE account_id=$1 AND id=$2', [await accountId(), userId])).rows[0] as { avatar_data: Buffer | null; avatar_hash: string | null } | undefined;
  if (!row?.avatar_data || (requestedHash !== undefined && requestedHash !== row.avatar_hash)) {
    throw error(404, 'Фото не найдено. Обновите карточку пользователя');
  }
  return row.avatar_data;
}
