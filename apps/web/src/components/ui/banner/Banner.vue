<script setup lang="ts">
import { computed, type Component, type HTMLAttributes } from 'vue';
import { AlertCircle, AlertTriangle, CheckCircle2, Info, X } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { bannerVariants, type BannerTone } from '.';
import { t } from '@/i18n';

const props = withDefaults(defineProps<{
  tone?: BannerTone;
  title?: string;
  dismissible?: boolean;
  dismissLabel?: string;
  hideIcon?: boolean;
  class?: HTMLAttributes['class'];
}>(), {
  tone: 'info',
  dismissible: false,
  hideIcon: false,
});

const emit = defineEmits<{ dismiss: [] }>();
const resolvedDismissLabel = computed(() => props.dismissLabel ?? t('Скрыть уведомление'));

const TONE_ICONS: Readonly<Record<BannerTone, Component>> = {
  neutral: Info,
  info: Info,
  success: CheckCircle2,
  warning: AlertTriangle,
  danger: AlertCircle,
};

const role = computed(() => (props.tone === 'danger' || props.tone === 'warning' ? 'alert' : 'status'));
const iconComponent = computed(() => TONE_ICONS[props.tone]);
</script>

<template>
  <div
    :role="role"
    :data-tone="tone"
    :class="cn(bannerVariants({ tone }), props.class)"
  >
    <span v-if="!hideIcon" class="mt-0.5 shrink-0" aria-hidden="true" data-icon-variant="mono">
      <slot name="icon">
        <component :is="iconComponent" class="size-4" />
      </slot>
    </span>

    <div class="flex min-w-0 flex-1 flex-wrap items-start justify-between gap-2">
      <div class="min-w-[10rem] flex-1 space-y-0.5">
        <p v-if="title" class="font-semibold">{{ title }}</p>
        <div v-if="$slots.default" class="text-xs leading-relaxed opacity-95">
          <slot />
        </div>
      </div>

      <div v-if="$slots.actions" class="flex shrink-0 flex-wrap items-center gap-1.5">
        <slot name="actions" />
      </div>
    </div>

    <Button
      v-if="dismissible"
      type="button"
      variant="ghost"
      size="icon-xs"
      class="-mr-1 -mt-0.5 size-6 shrink-0 text-current opacity-75 hover:bg-current/10 hover:text-current hover:opacity-100 [&_svg:not(.v5b-glass-icon)]:size-3.5"
      :aria-label="resolvedDismissLabel"
      @click="emit('dismiss')"
    >
      <X variant="mono" class="size-3.5" />
    </Button>
  </div>
</template>
