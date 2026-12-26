import { withoutEmoji } from '@avateam/shared';

/** Название доски, колонки или спринта без эмодзи; из одних эмодзи названия не бывает. */
export function plainName(name: string): string {
  const plain = withoutEmoji(name);
  if (!plain && name.trim()) {
    throw Object.assign(new Error('Название — словами: эмодзи в названиях не сохраняются'), { status: 400 });
  }
  return plain;
}
