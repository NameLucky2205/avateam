<script setup lang="ts">
// Аналитика работы ИИ-агентов в разработке: расход токенов/стоимости, принятое с 1-го раза,
// возвраты, отклонения в разборе и вклад агентов в релизы (GitLab #451).
import { computed, ref, watch } from 'vue';
import { formatMoney } from '@/lib/format';
import { api } from '../api';
import type { AgentAnalyticsResult } from '../api/dev-agent-analytics';
import { Bot, Coins, Loader2, RefreshCw } from '@/components/icons';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import DevSelect from './DevSelect.vue';
import DevTag from './DevTag.vue';
import PersonAvatar from './PersonAvatar.vue';
import ReportTaskList from './ReportTaskList.vue';
import type { ReportPick } from './report-main-view';
import { t } from '@/i18n';

const props = defineProps<{
  projectId?: number | null;
  releaseId?: number | null;
}>();

const emit = defineEmits<{
  (e: 'open-record', id: number): void;
  (e: 'pick', pick: ReportPick): void;
}>();

type WindowDays = 'all' | '7' | '30' | '90';
const WINDOW_OPTIONS: ReadonlyArray<{ value: WindowDays; label: string }> = [
  { value: '30', label: t('За 30 дней') },
  { value: '7', label: t('За 7 дней') },
  { value: '90', label: t('За 90 дней') },
  { value: 'all', label: t('За всё время') },
];

const windowDays = ref<WindowDays>('30');
const data = ref<AgentAnalyticsResult | null>(null);
const loading = ref(false);
const error = ref('');
const picked = ref<ReportPick | null>(null);

function computeFromDate(days: WindowDays): string | null {
  if (days === 'all') return null;
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - Number(days));
  return d.toISOString().slice(0, 10);
}

let loadGen = 0;

async function load(): Promise<void> {
  if (!api.devAgentAnalytics?.read) {
    data.value = null;
    return;
  }
  const gen = ++loadGen;
  loading.value = true;
  error.value = '';
  try {
    const res = await api.devAgentAnalytics.read({
      projectId: props.projectId ?? null,
      releaseId: props.releaseId ?? null,
      from: computeFromDate(windowDays.value),
    });
    if (gen === loadGen) data.value = res;
  } catch (e) {
    if (gen === loadGen) {
      error.value = e instanceof Error ? e.message : t('Не удалось загрузить аналитику работы агентов');
    }
  } finally {
    if (gen === loadGen) loading.value = false;
  }
}

watch(
  [() => props.projectId, () => props.releaseId, windowDays],
  () => { void load(); },
  { immediate: true },
);

function openTasks(title: string, ids: readonly number[]): void {
  if (!ids.length) return;
  const next: ReportPick = { title, ids: [...ids] };
  picked.value = next;
  emit('pick', next);
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) return t('{v0} млн', { v0: (n / 1_000_000).toFixed(2).replace('.', ',') });
  if (n >= 1_000) return t('{v0} тыс.', { v0: (n / 1_000).toFixed(1).replace('.', ',') });
  return String(n);
}

function formatRub(n: number): string {
  return formatMoney(n, { fractionDigits: 0 });
}

function formatUsd(n: number): string {
  return `$${n.toFixed(2)}`;
}

const hasAnyData = computed(() => {
  const d = data.value;
  if (!d) return false;
  return d.agents.length > 0 || d.releases.length > 0;
});

const metricBtn = 'h-auto min-h-7 min-w-7 border-0 rounded-md px-2 py-0.5 text-sm font-semibold tabular-nums text-primary underline-offset-2 hover:bg-primary/10 hover:underline active:bg-primary/15 motion-safe:active:translate-y-0';
</script>

<template>
  <div class="space-y-4" data-test="dev-agent-analytics">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="flex items-center gap-2">
        <Bot class="size-5 text-primary" aria-hidden="true" />
        <div>
          <h2 class="text-base font-semibold text-foreground">{{ t('Работа агентов') }}</h2>
          <p class="text-xs text-muted-foreground"> {{ t('Расход токенов и стоимости, принятое с первого раза, возвраты и вклад в релизы. Любое число открывает список задач.') }} </p>
        </div>
      </div>
      <div class="flex items-center gap-2">
        <DevSelect
          v-model="windowDays"
          :options="WINDOW_OPTIONS"
          :aria-label="t('Период аналитики агентов')"
          data-test="agent-analytics-period"
          class="h-8 w-auto border-control bg-background text-xs"
        />
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          :aria-label="t('Обновить аналитику агентов')"
          :disabled="loading"
          @click="load"
        >
          <RefreshCw class="size-4" :class="loading ? 'animate-spin' : ''" aria-hidden="true" />
        </Button>
      </div>
    </div>

    <Banner v-if="error" tone="danger">
      {{ error }}
      <template #actions>
        <Button type="button" size="sm" variant="destructive-soft" @click="load">{{ t('Повторить') }}</Button>
      </template>
    </Banner>

    <div v-else-if="loading && !data" class="flex items-center gap-2 p-6 text-sm text-muted-foreground">
      <Loader2 class="size-4 animate-spin" aria-hidden="true" /> {{ t('Считаем показатели работы агентов…') }} </div>

    <template v-else-if="data">
      <!-- Сводные KPI-карточки -->
      <div class="grid grid-cols-2 gap-3 lg:grid-cols-5" data-test="agent-analytics-kpis">
        <Card class="p-3.5">
          <p class="text-xs font-medium text-muted-foreground">{{ t('Выполнено задач') }}</p>
          <div class="mt-1.5 flex items-baseline gap-2">
            <Button
              v-if="data.totals.taskIds.done.length"
              type="button"
              variant="link"
              size="default"
              class="h-auto min-h-7 border-0 rounded p-0 text-2xl font-semibold tabular-nums text-foreground hover:text-primary"
              data-test="agent-kpi-done"
              @click="openTasks(t('Задачи, выполненные агентами'), data.totals.taskIds.done)"
            >
              {{ data.totals.doneCount }}
            </Button>
            <span v-else class="text-2xl font-semibold tabular-nums text-foreground" data-test="agent-kpi-done">0</span>
          </div>
          <p class="mt-1 text-xs text-muted-foreground">{{ t('прогонов:') }} {{ data.totals.runsCount }}</p>
        </Card>

        <Card class="p-3.5">
          <p class="text-xs font-medium text-muted-foreground">{{ t('Принято с 1-го раза') }}</p>
          <div class="mt-1.5 flex items-baseline gap-2">
            <Button
              v-if="data.totals.taskIds.acceptedFirstTry.length"
              type="button"
              variant="link"
              size="default"
              class="h-auto min-h-7 border-0 rounded p-0 text-2xl font-semibold tabular-nums text-status-success-fg"
              data-test="agent-kpi-first-try"
              @click="openTasks(t('Принято с первого раза'), data.totals.taskIds.acceptedFirstTry)"
            >
              {{ data.totals.acceptedFirstTryCount }}
            </Button>
            <span v-else class="text-2xl font-semibold tabular-nums text-foreground" data-test="agent-kpi-first-try">0</span>
            <span v-if="data.totals.firstTryRatePct != null" class="text-xs font-medium tabular-nums text-muted-foreground">
              {{ data.totals.firstTryRatePct }}%
            </span>
          </div>
          <p class="mt-1 text-xs text-muted-foreground">{{ t('без возвратов с проверки') }}</p>
        </Card>

        <Card class="p-3.5">
          <p class="text-xs font-medium text-muted-foreground">{{ t('Возвраты') }}</p>
          <div class="mt-1.5 flex items-baseline gap-2">
            <Button
              v-if="data.totals.taskIds.returned.length"
              type="button"
              variant="link"
              size="default"
              class="h-auto min-h-7 border-0 rounded p-0 text-2xl font-semibold tabular-nums text-status-warning-fg"
              data-test="agent-kpi-returned"
              @click="openTasks(t('Возвращённые задачи агентов'), data.totals.taskIds.returned)"
            >
              {{ data.totals.returnedCount }}
            </Button>
            <span v-else class="text-2xl font-semibold tabular-nums text-foreground" data-test="agent-kpi-returned">0</span>
          </div>
          <p class="mt-1 text-xs text-muted-foreground">{{ t('всего возвратов:') }} {{ data.totals.totalReturns }}</p>
        </Card>

        <Card class="p-3.5">
          <p class="text-xs font-medium text-muted-foreground">{{ t('Отклонено в разборе') }}</p>
          <div class="mt-1.5 flex items-baseline gap-2">
            <Button
              v-if="data.totals.taskIds.rejected.length"
              type="button"
              variant="link"
              size="default"
              class="h-auto min-h-7 border-0 rounded p-0 text-2xl font-semibold tabular-nums text-status-danger-fg"
              data-test="agent-kpi-rejected"
              @click="openTasks(t('Отклонённые в разборе задачи агентов'), data.totals.taskIds.rejected)"
            >
              {{ data.totals.rejectedCount }}
            </Button>
            <span v-else class="text-2xl font-semibold tabular-nums text-foreground" data-test="agent-kpi-rejected">0</span>
          </div>
          <p class="mt-1 text-xs text-muted-foreground">{{ t('не пошли в работу') }}</p>
        </Card>

        <Card class="col-span-2 p-3.5 lg:col-span-1">
          <p class="flex items-center gap-1 text-xs font-medium text-muted-foreground">
            <Coins class="size-3.5" aria-hidden="true" /> {{ t('Расход') }} </p>
          <p class="mt-1.5 text-xl font-semibold tabular-nums text-foreground" data-test="agent-kpi-cost">
            {{ formatRub(data.totals.costRub) }}
          </p>
          <p class="mt-1 text-xs tabular-nums text-muted-foreground">
            {{ formatUsd(data.totals.costUsd) }} · {{ formatTokens(data.totals.totalTokens) }} {{ t('ток.') }} </p>
        </Card>
      </div>

      <!-- Пустое состояние -->
      <Card v-if="!hasAnyData" class="p-6 text-center text-sm text-muted-foreground" data-test="agent-analytics-empty"> {{ t('За выбранный период нет задач или расхода токенов по агентам.') }} </Card>

      <!-- Разбивка по агентам -->
      <Card v-if="data.agents.length" class="overflow-hidden" data-test="agent-analytics-table">
        <div class="flex items-center justify-between border-b border-border/60 bg-muted/50 px-4 py-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          <span>{{ t('По агентам (') }}{{ data.agents.length }})</span>
          <span class="font-normal normal-case">{{ t('нажмите на число для списка задач') }}</span>
        </div>
        <Table class="min-w-[44rem] text-left">
          <TableHeader>
            <TableRow class="hover:bg-transparent">
              <TableHead class="px-4 py-2.5 text-xs font-medium">{{ t('Агент') }}</TableHead>
              <TableHead class="px-3 py-2.5 text-right text-xs font-medium">{{ t('Сделано') }}</TableHead>
              <TableHead class="px-3 py-2.5 text-right text-xs font-medium">{{ t('С 1-го раза') }}</TableHead>
              <TableHead class="px-3 py-2.5 text-right text-xs font-medium">{{ t('Возвраты') }}</TableHead>
              <TableHead class="px-3 py-2.5 text-right text-xs font-medium">{{ t('Отклонено') }}</TableHead>
              <TableHead class="px-3 py-2.5 text-right text-xs font-medium">{{ t('Токены (вход / выход)') }}</TableHead>
              <TableHead class="px-4 py-2.5 text-right text-xs font-medium">{{ t('Стоимость') }}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow
              v-for="a in data.agents"
              :key="a.agentId"
              :data-test="`agent-row-${a.agentKey}`"
            >
              <TableCell class="px-4 py-2.5">
                <div class="flex items-center gap-2.5">
                  <PersonAvatar :name="a.name" kind="agent" class="size-7 shrink-0 text-xs" />
                  <div class="min-w-0">
                    <p class="truncate font-medium text-foreground">{{ a.name }}</p>
                    <p class="truncate text-xs text-muted-foreground">
                      {{ a.agentKey }}<template v-if="a.model"> · {{ a.model }}</template>
                    </p>
                  </div>
                </div>
              </TableCell>
              <TableCell class="px-3 py-2.5 text-right">
                <Button
                  v-if="a.taskIds.done.length"
                  type="button"
                  variant="ghost"
                  size="xs"
                  :class="metricBtn"
                  :data-test="`agent-done-${a.agentKey}`"
                  @click="openTasks(t('{v0}: сделано', { v0: a.name }), a.taskIds.done)"
                >
                  {{ a.doneCount }}
                </Button>
                <span v-else class="text-xs text-muted-foreground">0</span>
              </TableCell>
              <TableCell class="px-3 py-2.5 text-right">
                <div class="inline-flex items-center justify-end gap-1.5">
                  <Button
                    v-if="a.taskIds.acceptedFirstTry.length"
                    type="button"
                    variant="ghost"
                    size="xs"
                    :class="metricBtn"
                    :data-test="`agent-first-try-${a.agentKey}`"
                    @click="openTasks(t('{v0}: принято с 1-го раза', { v0: a.name }), a.taskIds.acceptedFirstTry)"
                  >
                    {{ a.acceptedFirstTryCount }}
                  </Button>
                  <span v-else class="text-xs text-muted-foreground">0</span>
                  <DevTag
                    v-if="a.firstTryRatePct != null"
                    small
                    :tone="a.firstTryRatePct >= 80 ? 'success' : a.firstTryRatePct >= 50 ? 'warning' : 'danger'"
                  >
                    {{ a.firstTryRatePct }}%
                  </DevTag>
                </div>
              </TableCell>
              <TableCell class="px-3 py-2.5 text-right">
                <Button
                  v-if="a.taskIds.returned.length"
                  type="button"
                  variant="ghost"
                  size="xs"
                  :class="metricBtn"
                  :data-test="`agent-returned-${a.agentKey}`"
                  @click="openTasks(t('{v0}: возвраты', { v0: a.name }), a.taskIds.returned)"
                >
                  {{ a.returnedCount }}
                </Button>
                <span v-else class="text-xs text-muted-foreground">0</span>
              </TableCell>
              <TableCell class="px-3 py-2.5 text-right">
                <Button
                  v-if="a.taskIds.rejected.length"
                  type="button"
                  variant="ghost"
                  size="xs"
                  :class="metricBtn"
                  :data-test="`agent-rejected-${a.agentKey}`"
                  @click="openTasks(t('{v0}: отклонено в разборе', { v0: a.name }), a.taskIds.rejected)"
                >
                  {{ a.rejectedCount }}
                </Button>
                <span v-else class="text-xs text-muted-foreground">0</span>
              </TableCell>
              <TableCell class="px-3 py-2.5 text-right tabular-nums">
                <p class="text-xs font-medium text-foreground">{{ formatTokens(a.totalTokens) }}</p>
                <p class="text-xs text-muted-foreground">
                  {{ formatTokens(a.tokensIn) }} / {{ formatTokens(a.tokensOut) }}
                </p>
              </TableCell>
              <TableCell class="px-4 py-2.5 text-right tabular-nums">
                <p class="text-sm font-medium text-foreground">{{ formatRub(a.costRub) }}</p>
                <p class="text-xs text-muted-foreground">{{ formatUsd(a.costUsd) }}</p>
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </Card>

      <!-- Вклад агентов по релизам -->
      <Card v-if="data.releases.length" class="overflow-hidden" data-test="agent-analytics-releases">
        <div class="border-b border-border/60 bg-muted/50 px-4 py-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground"> {{ t('Вклад агентов в релизы') }} </div>
        <ul class="divide-y divide-border/60">
          <li
            v-for="rel in data.releases"
            :key="rel.releaseId"
            class="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 text-sm"
            :data-test="`agent-release-${rel.releaseId}`"
          >
            <div class="min-w-0 flex-1 basis-48">
              <p class="truncate font-medium text-foreground">
                {{ rel.name }}<template v-if="rel.version"> · {{ rel.version }}</template>
              </p>
              <p class="text-xs text-muted-foreground">
                <template v-if="rel.doneTasks > 0">
                  {{ t('Выполнено агентами:') }} {{ rel.agentDoneTasks }} {{ t('из') }} {{ rel.doneTasks }} {{ t('задач') }}
                </template>
                <template v-else>
                  {{ t('Вклад агентов:') }} {{ rel.agentTaskCount }} {{ t('из') }} {{ rel.totalTasks }} {{ t('задач') }}
                </template>
              </p>
            </div>
            <div class="flex flex-wrap items-center gap-2 text-xs tabular-nums">
              <DevTag tone="info">{{ t('Доля:') }} {{ rel.agentSharePct }}%</DevTag>
              <span class="text-muted-foreground">{{ formatTokens(rel.totalTokens) }} {{ t('ток.') }}</span>
              <span class="font-medium text-foreground">{{ formatRub(rel.costRub) }} ({{ formatUsd(rel.costUsd) }})</span>
              <Button
                v-if="rel.allAgentTaskIds.length"
                type="button"
                size="sm"
                variant="outline"
                class="min-h-7 text-xs"
                :data-test="`agent-release-tasks-${rel.releaseId}`"
                @click="openTasks(t('Задачи агентов в релизе «{v0}»', { v0: rel.name }), rel.agentTaskIds.length ? rel.agentTaskIds : rel.allAgentTaskIds)"
              > {{ t('Задачи (') }}{{ rel.agentTaskIds.length || rel.allAgentTaskIds.length }})
              </Button>
            </div>
          </li>
        </ul>
      </Card>
    </template>

    <ReportTaskList
      :pick="picked"
      @close="picked = null"
      @open-record="(id) => emit('open-record', id)"
    />
  </div>
</template>
