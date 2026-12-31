<script setup lang="ts" generic="T extends string | number">
import { computed, ref, type HTMLAttributes } from 'vue';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { SegmentedOption, SegmentedMode, SegmentedSize } from './types';

const props = withDefaults(defineProps<{
  modelValue: T;
  options: ReadonlyArray<SegmentedOption<T>>;
  mode?: SegmentedMode;
  size?: SegmentedSize;
  fullWidth?: boolean;
  disabled?: boolean;
  ariaLabel?: string;
  class?: HTMLAttributes['class'];
}>(), {
  mode: 'radio',
  size: 'sm',
  fullWidth: false,
  disabled: false,
});

const emit = defineEmits<{ (e: 'update:modelValue', value: T): void }>();

const rootEl = ref<HTMLElement | null>(null);

const containerRole = computed(() => {
  if (props.mode === 'tab') return 'tablist';
  if (props.mode === 'radio') return 'radiogroup';
  return 'group';
});

const itemRole = computed(() => {
  if (props.mode === 'tab') return 'tab';
  if (props.mode === 'radio') return 'radio';
  return undefined;
});

const containerSizeClass = computed(() => {
  if (props.size === 'xs') return 'h-7 p-[1px]';
  if (props.size === 'default') return 'h-[var(--v5b-density-control-h,2.25rem)] p-0.5';
  return 'h-8 p-0.5';
});

const sizeClass = computed(() => {
  if (props.size === 'xs') return 'h-full px-2 text-xs';
  if (props.size === 'default') return 'h-full px-3 text-sm';
  return 'h-full px-2.5 text-xs';
});

const activeIndex = computed(() =>
  props.options.findIndex((o) => o.value === props.modelValue && !props.disabled && !o.disabled),
);

const firstEnabledIndex = computed(() =>
  props.options.findIndex((o) => !props.disabled && !o.disabled),
);

function isOptionDisabled(opt: SegmentedOption<T>): boolean {
  return props.disabled || Boolean(opt.disabled);
}

function tabIndexOf(index: number, opt: SegmentedOption<T>): number | undefined {
  if (props.mode === 'toggle') return undefined;
  if (isOptionDisabled(opt)) return -1;
  const focusable = activeIndex.value >= 0 ? activeIndex.value : firstEnabledIndex.value;
  return index === focusable ? 0 : -1;
}

function selectOption(opt: SegmentedOption<T>): void {
  if (isOptionDisabled(opt)) return;
  if (opt.value !== props.modelValue) emit('update:modelValue', opt.value);
}

function focusIndex(index: number): void {
  const buttons = rootEl.value?.querySelectorAll<HTMLButtonElement>('button[data-segment-index]');
  const target = buttons ? [...buttons].find((b) => Number(b.dataset.segmentIndex) === index) : null;
  target?.focus();
}

function onKeydown(event: KeyboardEvent, currentIndex: number): void {
  if (props.mode === 'toggle' || event.altKey || event.ctrlKey || event.metaKey) return;
  const enabledIndices = props.options
    .map((opt, idx) => (isOptionDisabled(opt) ? -1 : idx))
    .filter((idx) => idx >= 0);
  if (enabledIndices.length < 2) return;

  const pos = enabledIndices.indexOf(currentIndex);
  if (pos < 0) return;

  let nextIndex: number | null = null;
  if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
    nextIndex = enabledIndices[(pos + 1) % enabledIndices.length]!;
  } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
    nextIndex = enabledIndices[(pos - 1 + enabledIndices.length) % enabledIndices.length]!;
  } else if (event.key === 'Home') {
    nextIndex = enabledIndices[0]!;
  } else if (event.key === 'End') {
    nextIndex = enabledIndices[enabledIndices.length - 1]!;
  }

  if (nextIndex === null) return;
  event.preventDefault();
  const target = props.options[nextIndex];
  if (!target) return;
  selectOption(target);
  focusIndex(nextIndex);
}
</script>

<template>
  <div
    ref="rootEl"
    :role="containerRole"
    :aria-label="ariaLabel"
    :data-mode="mode"
    :data-size="size"
    :class="cn(
      'inline-flex max-w-full flex-nowrap items-center gap-0.5 rounded-lg border border-[var(--v5b-segment-track-border)] bg-[var(--v5b-segment-track-bg)]',
      containerSizeClass,
      fullWidth ? 'w-full' : '',
      props.class,
    )"
  >
    <Button
      v-for="(opt, idx) in options"
      :key="String(opt.value)"
      type="button"
      variant="ghost"
      size="xs"
      :role="itemRole"
      :selected="modelValue === opt.value"
      :aria-checked="mode === 'radio' ? modelValue === opt.value : undefined"
      :aria-selected="mode === 'tab' ? modelValue === opt.value : undefined"
      :aria-pressed="mode === 'toggle' ? modelValue === opt.value : undefined"
      :disabled="isOptionDisabled(opt)"
      :tabindex="tabIndexOf(idx, opt)"
      :title="opt.title"
      :data-segment-index="idx"
      :data-test="opt.testId"
      :class="cn(
        'max-w-full min-w-0 gap-1.5 rounded-md enabled:data-[selected=true]:bg-[var(--v5b-segment-active-bg)] enabled:data-[selected=true]:shadow-[var(--v5b-segment-active-shadow)] enabled:aria-[pressed=true]:bg-[var(--v5b-segment-active-bg)] enabled:aria-[pressed=true]:shadow-[var(--v5b-segment-active-shadow)]',
        sizeClass,
        fullWidth ? 'flex-1' : '',
        modelValue === opt.value ? 'font-medium' : 'font-normal text-muted-foreground hover:text-foreground',
      )"
      @click="selectOption(opt)"
      @keydown="onKeydown($event, idx)"
    >
      <span class="truncate">{{ opt.label }}</span>
      <span
        v-if="opt.badge != null"
        class="shrink-0 rounded-full bg-muted px-1.5 text-xs font-medium tabular-nums text-muted-foreground"
      >{{ opt.badge }}</span>
    </Button>
  </div>
</template>
