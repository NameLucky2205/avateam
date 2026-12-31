<script setup lang="ts">
// Проверка перед запуском релиза (GitLab #392): что обязательно и на что обратить внимание.
// Замечания запуску не мешают и считаются по задачам, доступным смотрящему.
import { computed } from 'vue';
import type { ReleaseCard } from '../api/dev-product-releases';
import { Button } from '@/components/ui/button';
import { startChecks, type StartCheck } from './product-release';
import { t } from '@/i18n';

const props = defineProps<{
  release: ReleaseCard; today: string; starting: boolean;
  /** Проверки сборки: объём, вехи, оценки, зависимости. */
  extra?: readonly StartCheck[];
  /** Последний шаг сборки: закрывать панель некуда, а к замечанию можно перейти. */
  step?: boolean;
}>();
const emit = defineEmits<{ (e: 'start'): void; (e: 'fill'): void; (e: 'cancel'): void; (e: 'fix', key: string): void }>();

const checks = computed(() => [...startChecks(props.release, props.today), ...(props.extra ?? [])]);
const passed = computed(() => checks.value.filter((c) => c.state === 'ok').length);
const blocked = computed(() => props.release.missing.length > 0);
/** Готовность самого продукта чинят в его настройках, а не в форме релиза. */
const fillable = computed(() => props.release.missing.some((m) => m.key !== 'product'));
const TONE = {
  ok: 'bg-status-success-bg text-status-success-fg',
  missing: 'bg-[var(--v5b-destructive-soft-bg)] text-[var(--v5b-destructive-soft-fg)]',
  note: 'bg-status-warning-bg text-status-warning-fg',
} as const;
const WORD = { ok: t('да'), missing: t('заполните'), note: t('замечание') } as const;
</script>

<template>
  <section class="overflow-hidden rounded-lg border border-border bg-card" :aria-label="t('Проверка перед запуском')" data-test="release-start-panel">
    <header class="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-border bg-foreground/5 px-3 py-2 text-xs" :class="step && 'sm:px-4 sm:py-2.5'">
      <h4 class="font-semibold uppercase tracking-wide text-muted-foreground">{{ step ? t('5 · Проверка перед запуском · {v0} из {v1}', { v0: passed, v1: checks.length }) : t('Проверка перед запуском') }}</h4>
      <span class="text-muted-foreground">{{ t('с замечаниями запустить можно') }}</span>
    </header>
    <ul class="divide-y divide-border">
      <li v-for="c in checks" :key="c.key" class="flex items-center gap-3 px-3 py-2" :class="step && 'sm:px-4'" :data-test="`release-check-${c.key}`">
        <div class="min-w-0 flex-1">
          <p>{{ c.title }}</p>
          <p v-if="c.detail" class="text-xs text-muted-foreground">{{ c.detail }}</p>
        </div>
        <span class="shrink-0 rounded-full px-2 py-0.5 text-xs font-medium" :class="TONE[c.state]">{{ WORD[c.state] }}</span>
        <Button v-if="step && c.state !== 'ok' && c.key !== 'product' && c.key !== 'owner'" size="sm" variant="outline" :aria-label="t('Перейти: {v0}', { v0: c.title })" @click="emit('fix', c.key)">{{ t('Перейти') }}</Button>
      </li>
    </ul>
    <footer class="grid gap-2 border-t border-border px-3 py-2.5" :class="step && 'sm:px-4'">
      <p class="text-xs text-muted-foreground"> {{ t('После запуска релиз станет «в работе», а нынешний состав запомнится: всё, что добавят или уберут позже, будет видно как изменение после старта. Отменить запуск нельзя.') }} </p>
      <div class="flex flex-wrap gap-2">
        <Button size="sm" data-test="release-start-confirm" :disabled="blocked || starting" @click="emit('start')">{{ starting ? t('Запускаем…') : t('Запустить релиз') }}</Button>
        <Button v-if="fillable && !step" size="sm" variant="outline" data-test="release-start-fill" @click="emit('fill')">{{ t('Заполнить') }}</Button>
        <Button v-if="!step" size="sm" variant="ghost" :disabled="starting" @click="emit('cancel')">{{ t('Отмена') }}</Button>
      </div>
    </footer>
  </section>
</template>
