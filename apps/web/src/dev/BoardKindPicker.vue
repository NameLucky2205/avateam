<script setup lang="ts">
/**
 * Выбор вида доски — общий для «Новой доски» и настроек доски: раньше два
 * одинаковых ряда кнопок жили в обоих окнах и расходились бы при каждом новом
 * виде. Под рядом — одна строка о том, чем вид отличается.
 */
import { SegmentedControl } from '@/components/ui/segmented-control';
import { BOARD_KINDS, type BoardKindValue } from './board-kind';
import { t } from '@/i18n';

const kind = defineModel<BoardKindValue>({ required: true });
const hint = (v: BoardKindValue): string => {
  const raw = BOARD_KINDS.find((k) => k.value === v)?.hint;
  return raw ? t(raw) : '';
};
</script>

<template>
  <div class="space-y-1.5">
    <SegmentedControl
      v-model="kind"
      :options="BOARD_KINDS.map((k) => ({ ...k, label: t(k.label) }))"
      mode="radio"
      size="default"
      full-width
      :aria-label="t('Вид доски')"
    />
    <p class="text-xs text-muted-foreground">{{ hint(kind) }}</p>
  </div>
</template>
