<script setup lang="ts">
/**
 * Пузырь ленты сделки. Вставленный из письма счёт — таблицей с числами справа,
 * остальное — абзацами без пустых строк между ними. Длинное свёрнуто, чтобы
 * одна заметка не растягивала ленту на экран.
 */
import { computed, ref } from 'vue';
import { Button } from '@/components/ui/button';
import type { FeedItem } from './case-view';
import { isLongText, paragraphs } from './feed-text';
import { t } from '@/i18n';

const props = defineProps<{ item: FeedItem }>();
/** Ячейки короче — «шт.», «Без НДС» — не переносятся; переносится наименование. */
const SHORT_CELL = 24;
const open = ref(false);
const long = computed(() => isLongText(props.item.text, props.item.table ?? null));
const blocks = computed(() => paragraphs(props.item.text));
/** Первая полная строка — шапка таблицы; строки над ней — заголовки вроде «Спецификация». */
const head = computed(() => props.item.table?.rows.findIndex(row => row.length === props.item.table?.width) ?? -1);
/** Короткая строка (итог) прижата вправо: первая ячейка занимает лишние колонки. */
const span = (row: string[], width: number) => width - row.length + 1;
function alignRight(row: string[], index: number): boolean {
  const table = props.item.table;
  if (!table) return false;
  if (index === 0 && row.length < table.width) return row.length > 1;
  return table.right[table.width - row.length + index] ?? false;
}
</script>

<template>
  <div class="cw-bub" :class="item.tone">
    <div :class="{ 'cw-clamp': long && !open }">
      <div v-if="item.table" class="cw-tbl-wrap">
        <table class="cw-tbl">
          <tbody>
            <tr v-for="(row, r) in item.table.rows" :key="r" :class="{ head: r === head }">
              <td v-for="(cell, c) in row" :key="c" :colspan="c === 0 && row.length < item.table.width ? span(row, item.table.width) : undefined" :class="{ num: alignRight(row, c), nw: cell.length <= SHORT_CELL }">{{ cell }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <template v-else><p v-for="(block, b) in blocks" :key="b">{{ block }}</p></template>
    </div>
  </div>
  <Button v-if="long" type="button" variant="link" size="xs" class="mt-1 block h-auto px-0 py-0 text-xs" :aria-expanded="open" @click="open = !open">{{ open ? t('Свернуть') : t('Показать полностью') }}</Button>
</template>
