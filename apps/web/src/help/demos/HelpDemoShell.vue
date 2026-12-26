<script setup lang="ts">
// Общая оболочка интерактивного мини-экрана в справке:
// имитирует фрагмент рабочего интерфейса с демо-данными + живой журнал событий
// «Что происходит в системе» на каждый клик пользователя.

import { GlassIcon, RefreshCw, Sparkles, type GlassIconName } from '@/components/icons';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ht } from '../help-i18n';

export type DemoEventTone = 'info' | 'success' | 'warning' | 'danger';

export interface DemoEvent {
  readonly id: number;
  readonly badge: string;
  readonly tone: DemoEventTone;
  readonly title: string;
  readonly detail: string;
  readonly undo?: string;
}

const BADGE_VARIANT: Readonly<Record<DemoEventTone, 'soft-info' | 'soft-success' | 'soft-warning' | 'soft-danger'>> = {
  info: 'soft-info',
  success: 'soft-success',
  warning: 'soft-warning',
  danger: 'soft-danger',
};

withDefaults(defineProps<{
  title: string;
  subtitle: string;
  icon: GlassIconName;
  hint: string;
  events: readonly DemoEvent[];
}>(), {});

const emit = defineEmits<{ (e: 'reset'): void }>();
</script>

<template>
  <section
    class="overflow-hidden rounded-xl border border-border bg-surface-card shadow-xs"
    :aria-label="ht('Интерактивный пример: {title}', { title })"
    data-test="help-interactive-demo"
  >
    <!-- Верхняя панель мини-экрана -->
    <div class="flex items-start justify-between gap-2 border-b border-border bg-surface-subtle/70 px-3.5 py-2 sm:items-center">
      <div class="flex min-w-0 flex-1 items-center gap-2">
        <GlassIcon :name="icon" :size="18" class="shrink-0" />
        <div class="min-w-0">
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="truncate text-xs font-semibold text-foreground">{{ title }}</span>
            <Badge variant="soft-info" class="text-[10px]">{{ ht('Интерактивный пример') }}</Badge>
          </div>
          <p class="truncate text-[11px] text-muted-foreground">{{ subtitle }}</p>
        </div>
      </div>

      <Button
        type="button"
        variant="ghost"
        size="xs"
        class="h-6 shrink-0 gap-1 px-2 text-[11px] text-muted-foreground hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3"
        data-test="help-demo-reset"
        @click="emit('reset')"
      >
        <RefreshCw class="size-3" />
        {{ ht('Сбросить') }}
      </Button>
    </div>

    <!-- Живая рабочая зона (демо-экран) -->
    <div class="space-y-3 bg-background/60 p-3.5">
      <slot />
    </div>

    <!-- Журнал событий: что реально происходит в системе -->
    <div class="border-t border-border bg-surface-subtle/40 px-3.5 py-2.5" aria-live="polite" data-test="help-demo-events">
      <div class="mb-1.5 flex items-center justify-between gap-2">
        <span class="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          <Sparkles class="size-3.5 text-text-accent" aria-hidden="true" />
          {{ ht('Что происходит в Team ERP') }}
        </span>
        <span v-if="events.length" class="text-[11px] tabular-nums text-muted-foreground">
          {{ ht('Событий: {count}', { count: events.length }) }}
        </span>
      </div>

      <div v-if="events.length === 0" class="rounded-lg border border-dashed border-border bg-surface-card/60 px-3 py-2 text-xs text-muted-foreground">
        {{ hint }}
      </div>

      <ul v-else class="space-y-1.5">
        <li
          v-for="ev in events.slice(0, 3)"
          :key="ev.id"
          class="flex flex-wrap items-start gap-2 rounded-lg border border-border/70 bg-surface-card px-2.5 py-2 text-xs"
        >
          <Badge :variant="BADGE_VARIANT[ev.tone]" class="mt-0.5 shrink-0 text-[10px]">
            {{ ev.badge }}
          </Badge>
          <div class="min-w-0 flex-1 space-y-0.5">
            <p class="font-medium text-foreground">{{ ev.title }}</p>
            <p class="text-[11px] leading-relaxed text-muted-foreground">
              {{ ev.detail }}
              <span v-if="ev.undo" class="font-medium text-foreground/80"> · {{ ev.undo }}</span>
            </p>
          </div>
        </li>
      </ul>
    </div>
  </section>
</template>
