<script setup lang="ts">
// История запусков workflow. Каждый запуск раскрывается в step-лог (шаг → статус → detail).
import { ref } from 'vue';
import { formatDate as formatDateRu } from '@/lib/format';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { stepTypeMeta, type WorkflowRun, type WorkflowRunStatus } from './workflow-types';
import { ChevronRight, CheckCircle2, XCircle, Loader2 } from '@/components/icons';
import { t } from '@/i18n';

defineProps<{
  runs: WorkflowRun[];
  loading: boolean;
}>();

// раскрытые запуски по id
const expanded = ref<Set<number>>(new Set());

function toggle(id: number): void {
  const next = new Set(expanded.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  expanded.value = next;
}

function formatDate(iso: string | null | undefined): string {
  return formatDateRu(iso, { withTime: true });
}

function statusLabel(status: WorkflowRunStatus): string {
  if (status === 'success') return t('успех');
  if (status === 'failed') return t('ошибка');
  return t('выполняется');
}

function badgeClass(status: WorkflowRunStatus): string {
  if (status === 'success') return 'bg-status-success-bg text-status-success-fg';
  if (status === 'failed') return 'bg-status-danger-bg text-status-danger-fg';
  return 'bg-status-warning-bg text-status-warning-fg';
}

function stepTypeLabel(type: string): string {
  return type === 'notify' ? t('Уведомление') : stepTypeMeta(type as never)?.label ?? type;
}

function stepStatusClass(status: string): string {
  if (status === 'success' || status === 'ok') return 'text-status-success-fg';
  if (status === 'failed' || status === 'error') return 'text-destructive';
  if (status === 'skipped') return 'text-muted-foreground';
  return 'text-status-warning-fg';
}
</script>

<template>
  <div class="rounded-card border bg-card shadow-card">
    <ul class="flex flex-col divide-y">
      <li v-for="run in runs" :key="run.id" class="flex flex-col">
        <Button
          type="button"
          variant="ghost"
          size="default"
          :aria-expanded="expanded.has(run.id)"
          class="flex h-auto w-full justify-start gap-3 rounded-none border-0 px-4 py-3 text-left font-normal hover:bg-row-hover focus-visible:focus-ring-inset motion-safe:active:translate-y-0"
          @click="toggle(run.id)"
        >
          <ChevronRight
            class="size-4 shrink-0 text-muted-foreground transition-transform"
            :class="{ 'rotate-90': expanded.has(run.id) }"
          />
          <span
            class="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium"
            :class="badgeClass(run.status)"
          >
            <CheckCircle2 v-if="run.status === 'success'" class="size-3!" />
            <XCircle v-else-if="run.status === 'failed'" class="size-3!" />
            <Loader2 v-else class="size-3! animate-spin" />
            {{ statusLabel(run.status) }}
          </span>
          <span class="flex-1 truncate text-sm text-foreground">{{ t('Запуск #') }}{{ run.id }}</span>
          <span class="shrink-0 text-xs text-muted-foreground">{{ formatDate(run.startedAt) }}</span>
        </Button>

        <div v-if="expanded.has(run.id)" class="border-t bg-muted/30 px-4 py-3">
          <div class="mb-2 grid gap-1 text-xs text-muted-foreground sm:grid-cols-2">
            <span>{{ t('Начало:') }} {{ formatDate(run.startedAt) }}</span>
            <span>{{ t('Окончание:') }} {{ formatDate(run.finishedAt) }}</span>
          </div>

          <Banner v-if="run.error" tone="danger" class="mb-2 px-2.5 py-1.5 text-xs">
            {{ run.error }}
          </Banner>

          <div v-if="run.stepLog.length" class="flex flex-col gap-1.5">
            <div
              v-for="(entry, i) in run.stepLog"
              :key="`${run.id}-${entry.stepId}-${i}`"
              class="flex items-start gap-2 rounded-md bg-card px-2.5 py-1.5 text-xs shadow-sm"
            >
              <span class="shrink-0 font-medium text-foreground">{{ i + 1 }}.</span>
              <span class="shrink-0 text-foreground">{{ stepTypeLabel(entry.type) }}</span>
              <span class="shrink-0 font-medium" :class="stepStatusClass(entry.status)">· {{ entry.status }}</span>
              <span v-if="entry.detail" class="min-w-0 flex-1 break-words text-muted-foreground">{{ entry.detail }}</span>
            </div>
          </div>
          <p v-else class="text-xs text-muted-foreground">{{ t('Шаги не выполнялись.') }}</p>
        </div>
      </li>

      <li v-if="!runs.length && !loading" class="px-4 py-10 text-center text-sm text-muted-foreground"> {{ t('Запусков пока нет. Запустите сценарий вручную или дождитесь срабатывания триггера.') }} </li>
      <li v-if="loading" class="px-4 py-10 text-center text-sm text-muted-foreground">{{ t('Загрузка…') }}</li>
    </ul>
  </div>
</template>
