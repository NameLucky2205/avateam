<script setup lang="ts">
// Метка «Разработки»: заливка тона и точка. Без тона — нейтральная подпись без
// точки: компонент, оценка, метка GitLab.
import { computed } from 'vue';
import { Badge, type BadgeVariants } from '@/components/ui/badge';
import { DOT_CLASS, type DevTone } from './dev-tones';

const props = defineProps<{
  tone?: DevTone;
  /** Цвет точки, если он не совпадает с тоном. */
  dot?: DevTone;
  /** Компактная — для карточки доски и второй строки списка (12 px, WCAG AA). */
  small?: boolean;
}>();
const variant = computed<BadgeVariants['variant']>(() => (props.tone ? `soft-${props.tone}` : 'plain'));
</script>

<template>
  <Badge :variant="variant" class="max-w-full" :class="small && 'gap-1 px-1.5 py-0 text-xs leading-4'">
    <span v-if="tone" class="size-1.5 shrink-0 rounded-full" :class="DOT_CLASS[dot ?? tone]" aria-hidden="true" />
    <span class="truncate"><slot /></span>
  </Badge>
</template>
