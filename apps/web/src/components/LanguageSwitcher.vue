<script setup lang="ts">
import { computed, ref, type HTMLAttributes } from 'vue';
import { SegmentedControl, type SegmentedOption, type SegmentedSize } from '@/components/ui/segmented-control';
import { useI18n, type Locale } from '@/i18n';

const props = withDefaults(defineProps<{
  size?: SegmentedSize;
  persistRemote?: boolean;
  disabled?: boolean;
  class?: HTMLAttributes['class'];
}>(), {
  size: 'xs',
  persistRemote: true,
  disabled: false,
});

const { locale, t, setLocale } = useI18n();
const switching = ref(false);

const options = computed<readonly SegmentedOption<Locale>[]>(() => [
  { value: 'en', label: 'EN', title: t('Английский'), testId: 'lang-en' },
  { value: 'ru', label: 'RU', title: t('Русский'), testId: 'lang-ru' },
]);

async function applySelection(next: Locale): Promise<void> {
  if (switching.value || next === locale.value) return;
  switching.value = true;
  try {
    await setLocale(next, { persistRemote: props.persistRemote });
  } finally {
    switching.value = false;
  }
}

function onSelect(next: Locale): void {
  void applySelection(next);
}
</script>

<template>
  <SegmentedControl
    :model-value="locale"
    :options="options"
    mode="toggle"
    :size="size"
    :disabled="disabled || switching"
    :aria-label="t('Язык интерфейса')"
    :class="props.class"
    data-test="language-switcher"
    @update:model-value="onSelect"
  />
</template>
