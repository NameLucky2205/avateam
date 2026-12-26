/**
 * Справочник тегов на стороне браузера: цвет по имени и общий список.
 *
 * Теги живут в записях строками, а цвет и порядок — в справочнике. Держим его
 * в одном месте: иначе каждый экран грузил бы список сам, и цвет одного и того
 * же тега на доске и в списке мог бы разъехаться.
 */
import { ref } from 'vue';
import { api, type Tag } from './api';
import { tagStyle as tagStyleByName } from './dev/board-avatars';

export const tags = ref<Tag[]>([]);

let loading: Promise<void> | null = null;

/** Загрузить справочник один раз на вкладку. force — перечитать после правки. */
export async function loadTags(force = false): Promise<void> {
  if (!force && (tags.value.length > 0 || loading)) {
    await loading;
    return;
  }
  loading = (async () => {
    try {
      tags.value = await api.tags();
    } catch {
      // Справочник — украшение: без него теги остаются серыми, но работают.
      tags.value = [];
    } finally {
      loading = null;
    }
  })();
  await loading;
}

/** Цвет тега из справочника; null — цвет не задан или тега там нет. */
export function tagColor(name: string): string | null {
  const clean = name.trim().toLowerCase();
  return tags.value.find((t) => t.name.trim().toLowerCase() === clean)?.color ?? null;
}

/**
 * Стиль чипа тега.
 *
 * Задан цвет в справочнике — берём его. Не задан — прежняя раскладка по имени
 * (устойчивый пастельный тон): так тег хотя бы отличается от соседа, пока до
 * справочника не дошли руки.
 */
export function tagStyle(name: string): Record<string, string> {
  const color = tagColor(name);
  if (!color) return tagStyleByName(name);
  return {
    backgroundColor: `color-mix(in oklab, ${color} 14%, var(--background))`,
    color: `color-mix(in oklab, ${color} 50%, var(--foreground))`,
  };
}
