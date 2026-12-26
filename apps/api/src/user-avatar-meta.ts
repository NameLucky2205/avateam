/** Метаданные фото отделены от декодера: спискам и входу не нужна обработка изображений. */
export interface AvatarMetadata {
  userId: number;
  avatarUrl: string | null;
  avatarVersion: number;
}

export function avatarMetadata(userId: number, hash?: string | null, version?: number | null): AvatarMetadata {
  return { userId, avatarUrl: hash && /^[a-f0-9]{64}$/.test(hash) ? `/api/users/${userId}/avatar?v=${hash}` : null,
    avatarVersion: Number(version ?? 0) };
}

/** alias задаётся только кодом, не параметром запроса. Байты в справочники не попадают. */
export function avatarColumnsSql(alias: string): string {
  if (!/^[a-z_]+$/.test(alias)) throw new Error('Недопустимый псевдоним таблицы');
  return `CASE WHEN ${alias}.avatar_hash IS NULL THEN NULL ELSE '/api/users/'||${alias}.id::text||'/avatar?v='||${alias}.avatar_hash END AS "avatarUrl", ${alias}.avatar_version::double precision AS "avatarVersion"`;
}
