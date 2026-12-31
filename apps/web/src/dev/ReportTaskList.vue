<script setup lang="ts">
// Панель «по каким задачам посчитано»: открывается из любого числа «Отчётов» (GitLab #396).
import { computed, ref, watch } from 'vue';
import { api } from '../api';
import { REPORT_TASKS_LIMIT, type ReportTask } from '../api/dev-reports';
import { createLatestGuard } from '../lib/latest';
import { Loader2 } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet';
import DevExportMenu from './DevExportMenu.vue';
import DevTag from './DevTag.vue';
import PersonAvatar from './PersonAvatar.vue';
import { pointsText, tasksText } from './backlog-rows';
import { daysText, type ReportPick } from './report-main-view';
import type { DevTone } from './dev-tones';
import { t as tr } from '@/i18n';

const props = defineProps<{ pick: ReportPick | null }>();
const emit = defineEmits<{ close: []; 'open-record': [id: number] }>();

const tasks = ref<ReportTask[] | null>(null);
const error = ref('');
const guard = createLatestGuard();

async function load(): Promise<void> {
  const ticket = guard.begin();
  tasks.value = null;
  error.value = '';
  if (!props.pick) return;
  try {
    const list = await api.devReports.tasks(props.pick.ids.slice(0, REPORT_TASKS_LIMIT));
    if (guard.isCurrent(ticket)) tasks.value = list;
  } catch (e) {
    if (guard.isCurrent(ticket)) error.value = e instanceof Error && e.message ? e.message : tr('Не удалось загрузить задачи');
  }
}
watch(() => props.pick, load, { immediate: true });

const total = computed(() => props.pick?.total ?? props.pick?.ids.length ?? 0);
const shown = computed(() => Math.min(props.pick?.ids.length ?? 0, REPORT_TASKS_LIMIT));
function tone(t: ReportTask): DevTone {
  if (t.statusKey === 'review') return 'amber';
  if (t.statusKey === 'in_progress') return 'info';
  return t.statusActive === false && t.statusKey !== 'cancelled' ? 'success' : 'neutral';
}
const place = (t: ReportTask): string => [t.projectName, t.boardName].filter(Boolean).join(' · ');
</script>

<template>
  <Sheet :open="pick !== null" @update:open="(open) => { if (!open) emit('close'); }">
    <SheetContent class="flex w-full flex-col gap-0 p-0 sm:max-w-xl" :description="tr('Задачи, по которым посчитано число отчёта')">
      <header class="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border px-4 py-3 pr-12">
        <div class="min-w-0 grow basis-48">
          <SheetTitle class="text-base font-semibold">{{ pick?.title }}</SheetTitle>
          <p class="text-xs text-muted-foreground">{{ shown < total ? tr('Показаны {v0} из {v1}: сначала самые давние', { v0: shown, v1: total }) : tasksText(total) }}</p>
        </div>
        <DevExportMenu v-if="tasks?.length" endpoint="/api/dev/export/tasks" :cards="tasks" :fallback-name="tr('Задачи отчёта')" />
      </header>
      <div class="min-h-0 flex-1 overflow-y-auto" data-test="report-tasks">
        <p v-if="error" role="alert" class="m-4 rounded-md bg-status-danger-bg px-3 py-2 text-sm text-status-danger-fg">
          {{ error }} <Button type="button" variant="link" size="xs" class="inline-flex h-auto min-h-6 items-center border-0 p-0 align-baseline text-sm font-medium text-status-danger-fg underline" @click="load">{{ tr('Повторить') }}</Button>
        </p>
        <p v-else-if="!tasks" class="flex items-center gap-2 p-4 text-sm text-muted-foreground"><Loader2 class="size-4 animate-spin" /> {{ tr('Загружаю задачи…') }}</p>
        <p v-else-if="!tasks.length" class="p-4 text-sm text-muted-foreground">{{ tr('Этих задач больше нет, или доступ к ним закрыли.') }}</p>
        <ul v-else class="divide-y divide-border/60">
          <li v-for="t in tasks" :key="t.id">
            <Button
              type="button"
              variant="ghost"
              size="default"
              class="flex h-auto w-full items-start justify-start gap-3 whitespace-normal rounded-none border-0 px-4 py-2.5 text-left font-normal hover:bg-row-hover focus-visible:focus-ring-inset motion-safe:active:translate-y-0"
              @click="emit('open-record', t.id)"
            >
              <span class="min-w-0 flex-1">
                <span class="line-clamp-2 text-sm font-medium">{{ t.title }}</span>
                <span class="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                  <span class="tabular-nums">{{ t.key }}</span>
                  <DevTag v-if="t.columnName || t.statusName" :tone="tone(t)" small>{{ t.columnName ?? t.statusName }}</DevTag>
                  <span v-if="place(t)" class="min-w-0 truncate">{{ place(t) }}</span>
                  <span v-if="t.estimate != null">{{ pointsText(t.estimate) }}</span>
                </span>
              </span>
              <span class="flex shrink-0 flex-col items-end gap-1">
                <span v-if="pick?.days?.has(t.id)" class="text-sm font-semibold tabular-nums" :title="pick.daysHint">{{ daysText(pick.days.get(t.id)!) }}</span>
                <span v-if="t.assignees.length" class="flex -space-x-1">
                  <PersonAvatar
                    v-for="a in t.assignees.slice(0, 3)" :key="a.id" :name="a.name" :kind="a.kind === 'agent' ? 'agent' : 'person'"
                    class="size-6 text-xs ring-2 ring-background" :title="a.name"
                  />
                </span>
              </span>
            </Button>
          </li>
        </ul>
      </div>
    </SheetContent>
  </Sheet>
</template>
