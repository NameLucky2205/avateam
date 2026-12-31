<script setup lang="ts">
import { computed } from 'vue';
import type { HolidayPreferences, HolidayTheme } from '@avateam/shared';
import { Progress } from '@/components/ui/progress';
import { t } from '@/i18n';

const props = defineProps<{ theme: HolidayTheme; preferences: HolidayPreferences; percent: number }>();
const kind = computed(() => props.preferences.mode === 'off' ? 'plain' : props.preferences.progress);
</script>

<template>
  <Progress
    :aria-label="t('Выполнение чек-листа')" :model-value="Math.min(100, Math.max(0, percent))"
    :class="kind" :style="{ '--holiday-color': theme.color }"
  />
</template>

<style scoped>
.accent > :deep(div) {
  background: linear-gradient(90deg, color-mix(in srgb, var(--holiday-color) 75%, var(--foreground)), var(--holiday-color));
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--foreground) 25%, transparent);
}
.candy > :deep(div) {
  background: repeating-linear-gradient(-55deg, #ce354b 0 6px, #fff5ec 6px 12px);
  box-shadow: inset 0 0 0 1px #b51a3229;
}
.snow > :deep(div) {
  background: radial-gradient(ellipse 52% 100% at top, #eaf9ff 94%, transparent) 0 0 / 14px 45% repeat-x,
              linear-gradient(#99daf5, #2179b6);
}
</style>
