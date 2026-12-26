<script setup lang="ts">
// Шкала цвета состояния: ход спринта, доля в релизе. Цвета — те же, что у точек меток (dev-tones.ts).
import { DOT_CLASS, type DevTone } from './dev-tones';

defineProps<{ percent: number; tone: DevTone; label: string }>();
</script>

<template>
  <span
    class="block h-1.5 w-full overflow-hidden rounded-full bg-muted-foreground/15" role="progressbar" :aria-label="label"
    :aria-valuenow="percent" aria-valuemin="0" aria-valuemax="100"
  >
    <span class="block h-full rounded-full" :class="DOT_CLASS[tone]" :style="{ width: `${Math.min(100, Math.max(0, percent))}%` }" />
  </span>
</template>
