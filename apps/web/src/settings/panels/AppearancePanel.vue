<script setup lang="ts">
// Подраздел «Тема и цвета» раздела Настройки: тема (светлая/тёмная/системная/высокий контраст),
// плотность интерфейса (обычная/компактная) и фирменный (акцентный) цвет.
import { computed, onMounted } from 'vue';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { SegmentedControl, type SegmentedOption } from '@/components/ui/segmented-control';
import { Check, RotateCcw, Sun, Moon, Monitor, Eye } from '@/components/icons';
import { ACCENT_PRESETS, accent, setAccent, resetAccent, DEFAULT_ACCENT_COLOR } from '../../color-scheme';
import { isDark, isHighContrast, themeMode, setThemeMode, setHighContrast, type ThemeMode } from '../../theme';
import { density, initDensity, setDensity, type UiDensity } from '../density';
import { t } from '@/i18n';

const current = computed(() => accent.value.toLowerCase());
const isDefault = computed(() => current.value === DEFAULT_ACCENT_COLOR.toLowerCase());

const THEME_OPTIONS: { key: ThemeMode; label: string; icon: typeof Sun }[] = [
  { key: 'light', label: t('Светлая'), icon: Sun },
  { key: 'dark', label: t('Тёмная'), icon: Moon },
  { key: 'system', label: t('Системная'), icon: Monitor },
];

const DENSITY_OPTIONS: ReadonlyArray<SegmentedOption<UiDensity>> = [
  { value: 'comfortable', label: t('Обычная') },
  { value: 'compact', label: t('Компактная') },
];

const themeSegmentBtnClass =
  'h-8 gap-1.5 rounded-md px-3 text-sm enabled:data-[selected=true]:bg-[var(--v5b-segment-active-bg)] enabled:data-[selected=true]:shadow-[var(--v5b-segment-active-shadow)] enabled:aria-[pressed=true]:bg-[var(--v5b-segment-active-bg)] enabled:aria-[pressed=true]:shadow-[var(--v5b-segment-active-shadow)]';

onMounted(() => {
  initDensity();
});

function selectTheme(key: ThemeMode): void {
  setHighContrast(false);
  setThemeMode(key);
}

function onCustom(e: Event): void {
  const v = (e.target as HTMLInputElement).value;
  if (v) setAccent(v);
}
</script>

<template>
  <div class="grid gap-5">
    <div>
      <Label class="text-xs uppercase tracking-wide text-muted-foreground">{{ t('Тема') }}</Label>
      <div
        role="group"
        :aria-label="t('Тема')"
        class="mt-2 inline-flex max-w-full flex-wrap items-center gap-0.5 rounded-lg border border-[var(--v5b-segment-track-border)] bg-[var(--v5b-segment-track-bg)] p-0.5"
      >
        <Button
          v-for="t in THEME_OPTIONS"
          :key="t.key"
          type="button"
          variant="ghost"
          size="sm"
          :selected="!isHighContrast && themeMode === t.key"
          :aria-pressed="!isHighContrast && themeMode === t.key"
          :class="[
            themeSegmentBtnClass,
            !isHighContrast && themeMode === t.key ? 'font-medium' : 'font-normal text-muted-foreground hover:text-foreground',
          ]"
          @click="selectTheme(t.key)"
        >
          <component :is="t.icon" class="size-4" /> {{ t.label }}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          :selected="isHighContrast"
          :aria-pressed="isHighContrast"
          :class="[
            themeSegmentBtnClass,
            isHighContrast ? 'font-medium' : 'font-normal text-muted-foreground hover:text-foreground',
          ]"
          @click="setHighContrast(!isHighContrast)"
        >
          <Eye class="size-4" /> {{ t('Высокий контраст') }} </Button>
      </div>
      <p v-if="isHighContrast" class="mt-1.5 text-xs text-muted-foreground"> {{ t('Активна светлая контрастная палитра (WCAG AAA) со стандартным акцентным цветом.') }} </p>
    </div>

    <div>
      <Label class="text-xs uppercase tracking-wide text-muted-foreground">{{ t('Плотность интерфейса') }}</Label>
      <p class="mt-0.5 text-xs text-muted-foreground">{{ t('Высота строк таблиц и внутренние отступы.') }}</p>
      <SegmentedControl
        :model-value="density"
        :options="DENSITY_OPTIONS"
        mode="radio"
        size="default"
        :aria-label="t('Плотность интерфейса')"
        class="mt-2"
        @update:model-value="setDensity"
      />
    </div>

    <div>
      <Label class="text-xs uppercase tracking-wide text-muted-foreground">{{ t('Фирменный (акцентный) цвет') }}</Label>
      <p class="mt-0.5 text-xs text-muted-foreground">{{ t('Кнопки, активные вкладки, ссылки, статусы. Работает в светлой и тёмной теме.') }}</p>
    </div>

    <div>
      <Label class="text-xs uppercase tracking-wide text-muted-foreground">{{ t('Пресеты') }}</Label>
      <div class="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
        <Button
          v-for="p in ACCENT_PRESETS"
          :key="p.accent"
          type="button"
          variant="outline"
          size="sm"
          :selected="current === p.accent.toLowerCase()"
          :aria-pressed="current === p.accent.toLowerCase()"
          class="h-auto w-full justify-start gap-2 px-2.5 py-2 text-left text-sm font-normal"
          :class="current === p.accent.toLowerCase() ? 'ring-1 ring-primary' : ''"
          @click="setAccent(p.accent)"
        >
          <span class="size-5 shrink-0 rounded-full ring-1 ring-black/10" :style="{ background: isDark ? p.dark.primary : p.light.primary }"></span>
          <span class="min-w-0 flex-1 truncate">{{ t(p.name) }}</span>
          <Check v-if="current === p.accent.toLowerCase()" class="size-3.5 shrink-0 text-primary" />
        </Button>
      </div>
    </div>

    <div class="flex flex-wrap items-center justify-between gap-3 border-t pt-3">
      <div class="flex items-center gap-2">
        <Label for="cs-custom" class="text-sm text-muted-foreground">{{ t('Свой цвет') }}</Label>
        <input id="cs-custom" type="color" :value="current" class="size-8 cursor-pointer rounded border bg-transparent p-0.5" @input="onCustom" />
        <span class="font-mono text-xs text-muted-foreground">{{ current }}</span>
      </div>
      <Button type="button" variant="ghost" size="sm" :disabled="isDefault" @click="resetAccent">
        <RotateCcw class="size-4" /> {{ t('Сбросить') }} </Button>
    </div>
  </div>
</template>
