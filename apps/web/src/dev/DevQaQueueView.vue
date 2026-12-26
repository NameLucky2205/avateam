<script setup lang="ts">
// Экран «Проверка» — очередь QA и готовность релизов к выпуску (GitLab #429).
// Показывает задачи в статусе/колонке проверки с временем ожидания, окружением выкладки
// и быстрыми действиями «Принять» и «Вернуть» (с причиной возврата #404).
import { computed, ref, watch } from 'vue';
import { severityLabel } from '@avateam/shared';
import {
  api,
  type QaEnvironment,
  type QaQueueItem,
  type QaQueueResult,
} from '../api';
import { openConfirmDialog } from '@/lib/confirm-dialog';
import { withOpenChildrenConsent } from '../records/open-children-consent';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/sonner';
import {
  Check, Clock, Loader2, RefreshCw, RotateCcw, ShieldCheck,
} from '@/components/icons';
import DevReturnReasonDialog from './DevReturnReasonDialog.vue';
import DevSelect from './DevSelect.vue';
import DevTag from './DevTag.vue';
import { severityTone, type DevTone } from './dev-tones';
import { plural } from './intake-rows';
import { PHONE_ROW } from './phone-row';

const props = defineProps<{
  /** Открытый проект; null — все проекты. */
  projectId: number | null;
  /** Проекты выбранного продукта; null — все. */
  projectIds?: ReadonlySet<number> | null;
  /** Фильтр по релизу (например, при переходе из карточки релиза). */
  initialReleaseId?: number | null;
  /** Счётчик внешних правок: перечитываем очередь. */
  changedAt?: unknown;
}>();

const emit = defineEmits<{
  (e: 'open-record', id: number): void;
  (e: 'changed'): void;
  (e: 'release-change', releaseId: number | null): void;
}>();

const ALL_PROJECTS = 'all';
const ALL_RELEASES = 'all';

const scopeProject = ref<'all' | number>(props.projectId ?? ALL_PROJECTS);
const selectedRelease = ref<'all' | number>(props.initialReleaseId ?? ALL_RELEASES);
const envFilter = ref<'all' | QaEnvironment>('all');

const loading = ref(false);
const error = ref('');
const result = ref<QaQueueResult | null>(null);
const busyId = ref<number | null>(null);
const returnDialog = ref<InstanceType<typeof DevReturnReasonDialog> | null>(null);

let generation = 0;

watch(() => props.projectId, (next) => {
  scopeProject.value = next ?? ALL_PROJECTS;
});

watch(() => props.initialReleaseId, (next) => {
  selectedRelease.value = next ?? ALL_RELEASES;
});

async function load(): Promise<void> {
  const current = ++generation;
  loading.value = true;
  error.value = '';
  try {
    const data = await api.devQa.list({
      projectId: scopeProject.value === ALL_PROJECTS ? null : scopeProject.value,
      releaseId: selectedRelease.value === ALL_RELEASES ? null : selectedRelease.value,
    });
    if (current !== generation) return;
    result.value = data;
  } catch (e) {
    if (current !== generation) return;
    error.value = e instanceof Error ? e.message : 'Не удалось загрузить очередь проверки';
  } finally {
    if (current === generation) loading.value = false;
  }
}

watch(
  [scopeProject, selectedRelease, () => props.changedAt],
  () => { void load(); },
  { immediate: true },
);

function pickRelease(val: 'all' | number): void {
  selectedRelease.value = val;
  emit('release-change', val === ALL_RELEASES ? null : val);
}

/** Базовый список с учётом полосы продукта (когда не выбран конкретный проект/релиз). */
const scopedItems = computed<QaQueueItem[]>(() => {
  const list = result.value?.items ?? [];
  if (scopeProject.value !== ALL_PROJECTS || selectedRelease.value !== ALL_RELEASES || !props.projectIds) {
    return list;
  }
  return list.filter((item) => item.projectId === null || props.projectIds!.has(item.projectId));
});

const visibleItems = computed<QaQueueItem[]>(() => {
  if (envFilter.value === 'all') return scopedItems.value;
  return scopedItems.value.filter((item) => item.environment === envFilter.value);
});

const summary = computed(() => {
  const byEnv: Record<QaEnvironment, number> = { prod: 0, staging: 0, test: 0, none: 0 };
  let overdue = 0;
  for (const item of scopedItems.value) {
    byEnv[item.environment] += 1;
    if (item.overdue) overdue += 1;
  }
  return { total: scopedItems.value.length, overdue, byEnv };
});

const projectOptions = computed<Array<{ value: 'all' | number; label: string }>>(() => {
  const list = result.value?.projects ?? [];
  const opts: Array<{ value: 'all' | number; label: string }> = [
    { value: ALL_PROJECTS, label: 'Все проекты' },
  ];
  for (const p of list) opts.push({ value: p.id, label: p.name });
  if (typeof scopeProject.value === 'number' && !opts.some((o) => o.value === scopeProject.value)) {
    opts.push({ value: scopeProject.value, label: `Проект #${scopeProject.value}` });
  }
  return opts;
});

const releaseOptions = computed<Array<{ value: 'all' | number; label: string }>>(() => {
  const list = result.value?.releases ?? [];
  const opts: Array<{ value: 'all' | number; label: string }> = [
    { value: ALL_RELEASES, label: 'Все релизы' },
  ];
  for (const r of list) {
    const title = r.version ? `${r.name} · ${r.version}` : r.name;
    const qaSuffix = r.unverifiedCount > 0 ? ` (${r.unverifiedCount} на проверке)` : '';
    opts.push({ value: r.id, label: `${title}${qaSuffix}` });
  }
  if (typeof selectedRelease.value === 'number' && !opts.some((o) => o.value === selectedRelease.value)) {
    opts.push({ value: selectedRelease.value, label: `Релиз #${selectedRelease.value}` });
  }
  return opts;
});

const activeReleasesWithQa = computed(() =>
  (result.value?.releases ?? []).filter((r) => r.unverifiedCount > 0 || r.id === selectedRelease.value),
);

const ENV_CHIPS: ReadonlyArray<{ key: 'all' | QaEnvironment; label: string }> = [
  { key: 'all', label: 'Все окружения' },
  { key: 'staging', label: 'staging' },
  { key: 'test', label: 'test' },
  { key: 'prod', label: 'prod' },
  { key: 'none', label: 'нет выкладки' },
];

function formatWaiting(hours: number): string {
  if (hours < 1) return '< 1 ч';
  if (hours < 24) return `${Math.round(hours)} ч`;
  const days = Math.floor(hours / 24);
  const rem = Math.round(hours - days * 24);
  return rem > 0 ? `${days} дн. ${rem} ч` : `${days} дн.`;
}

function waitingTone(item: QaQueueItem): DevTone {
  if (item.overdue) return 'danger';
  if (item.waitingHours >= 8) return 'warning';
  return 'neutral';
}

function envBadge(item: QaQueueItem): { label: string; tone: DevTone; title: string } {
  const failed = item.deployStatus === 'failed';
  if (item.environment === 'none') {
    return { label: 'нет выкладки', tone: 'neutral', title: 'Выкладка кода не зафиксирована' };
  }
  const baseLabel = item.environment;
  const label = failed ? `${baseLabel} · сбой` : baseLabel;
  const tone: DevTone = failed
    ? 'danger'
    : item.environment === 'prod'
      ? 'success'
      : item.environment === 'staging'
        ? 'info'
        : 'amber';
  const namePart = item.environmentName ? `Окружение: ${item.environmentName}` : `Окружение: ${baseLabel}`;
  const atPart = item.deployedAt ? ` · ${new Date(item.deployedAt).toLocaleString('ru-RU')}` : '';
  return { label, tone, title: `${namePart}${atPart}` };
}

function resetFilters(): void {
  scopeProject.value = ALL_PROJECTS;
  pickRelease(ALL_RELEASES);
  envFilter.value = 'all';
}

const hasActiveFilter = computed(() =>
  scopeProject.value !== ALL_PROJECTS || selectedRelease.value !== ALL_RELEASES || envFilter.value !== 'all',
);

async function approve(item: QaQueueItem): Promise<void> {
  if (busyId.value !== null || !item.canChange) return;
  busyId.value = item.id;
  try {
    const res = await withOpenChildrenConsent(
      (closeChildren) => api.devQa.approve(item.id, closeChildren ? { closeChildren: true } : {}),
      (message) => openConfirmDialog({
        title: `Закрыть «${item.title}» вместе с подзадачами?`,
        message,
        confirmLabel: 'Закрыть вместе',
      }),
    );
    if (!res) return;
    toast.success(`Задача ${item.key} принята`);
    emit('changed');
    await load();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : 'Не удалось принять задачу');
  } finally {
    busyId.value = null;
  }
}

async function returnToWork(item: QaQueueItem): Promise<void> {
  if (busyId.value !== null || !item.canChange) return;
  const answer = await returnDialog.value?.ask(`Возврат задачи ${item.key} «${item.title}» с проверки`);
  if (!answer) return;
  busyId.value = item.id;
  try {
    await api.devQa.returnTask(item.id, {
      returnReason: answer.returnReason,
      returnNote: answer.returnNote,
    });
    toast.success(`Задача ${item.key} возвращена в работу`);
    emit('changed');
    await load();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : 'Не удалось вернуть задачу');
  } finally {
    busyId.value = null;
  }
}
</script>

<template>
  <section
    class="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pb-5 text-sm"
    aria-label="Очередь проверки QA"
    data-test="qa-queue-view"
  >
    <header class="flex flex-wrap items-start justify-between gap-3" :class="PHONE_ROW">
      <div class="min-w-0">
        <h2 class="flex items-center gap-2 text-lg font-semibold text-foreground">
          <ShieldCheck class="size-5 shrink-0 text-primary" aria-hidden="true" />
          <span>Проверка</span>
        </h2>
        <p class="text-xs text-muted-foreground">
          Очередь задач на проверке QA и готовность релизов к выпуску
        </p>
      </div>
      <Button
        type="button"
        size="sm"
        variant="outline"
        class="min-h-8 [&_svg:not(.v5b-glass-icon)]:size-3.5"
        :disabled="loading"
        data-test="qa-refresh"
        @click="load"
      >
        <RefreshCw class="size-3.5" :class="loading && 'animate-spin'" />
        Обновить
      </Button>
    </header>

    <!-- Сводка по очереди -->
    <div class="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6" data-test="qa-summary">
      <div class="rounded-lg border border-border bg-card px-3 py-2">
        <p class="text-xs text-muted-foreground">Всего на проверке</p>
        <p class="mt-0.5 text-lg font-semibold tabular-nums text-foreground" data-test="qa-summary-total">{{ summary.total }}</p>
      </div>
      <div class="rounded-lg border border-border bg-card px-3 py-2">
        <p class="text-xs text-muted-foreground">Ждут &gt; 24 ч</p>
        <p
          class="mt-0.5 text-lg font-semibold tabular-nums"
          :class="summary.overdue > 0 ? 'text-status-danger-fg' : 'text-foreground'"
          data-test="qa-summary-overdue"
        >
          {{ summary.overdue }}
        </p>
      </div>
      <Button
        type="button"
        variant="outline"
        size="sm"
        :selected="envFilter === 'staging'"
        :aria-pressed="envFilter === 'staging'"
        class="block h-auto min-h-12 w-full px-3 py-2 text-left font-normal whitespace-normal shadow-none motion-safe:active:translate-y-0"
        data-test="qa-summary-env-staging"
        @click="envFilter = envFilter === 'staging' ? 'all' : 'staging'"
      >
        <p class="text-xs text-muted-foreground">staging</p>
        <p class="mt-0.5 text-lg font-semibold tabular-nums text-foreground">{{ summary.byEnv.staging }}</p>
      </Button>
      <Button
        type="button"
        variant="outline"
        size="sm"
        :selected="envFilter === 'test'"
        :aria-pressed="envFilter === 'test'"
        class="block h-auto min-h-12 w-full px-3 py-2 text-left font-normal whitespace-normal shadow-none motion-safe:active:translate-y-0"
        data-test="qa-summary-env-test"
        @click="envFilter = envFilter === 'test' ? 'all' : 'test'"
      >
        <p class="text-xs text-muted-foreground">test</p>
        <p class="mt-0.5 text-lg font-semibold tabular-nums text-foreground">{{ summary.byEnv.test }}</p>
      </Button>
      <Button
        type="button"
        variant="outline"
        size="sm"
        :selected="envFilter === 'prod'"
        :aria-pressed="envFilter === 'prod'"
        class="block h-auto min-h-12 w-full px-3 py-2 text-left font-normal whitespace-normal shadow-none motion-safe:active:translate-y-0"
        data-test="qa-summary-env-prod"
        @click="envFilter = envFilter === 'prod' ? 'all' : 'prod'"
      >
        <p class="text-xs text-muted-foreground">prod</p>
        <p class="mt-0.5 text-lg font-semibold tabular-nums text-foreground">{{ summary.byEnv.prod }}</p>
      </Button>
      <Button
        type="button"
        variant="outline"
        size="sm"
        :selected="envFilter === 'none'"
        :aria-pressed="envFilter === 'none'"
        class="block h-auto min-h-12 w-full px-3 py-2 text-left font-normal whitespace-normal shadow-none motion-safe:active:translate-y-0"
        data-test="qa-summary-env-none"
        @click="envFilter = envFilter === 'none' ? 'all' : 'none'"
      >
        <p class="text-xs text-muted-foreground">нет выкладки</p>
        <p class="mt-0.5 text-lg font-semibold tabular-nums text-foreground">{{ summary.byEnv.none }}</p>
      </Button>
    </div>

    <!-- Готовность релизов к выпуску (быстрый фильтр по релизу) -->
    <div
      v-if="activeReleasesWithQa.length > 0"
      class="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-xs"
      data-test="qa-releases-bar"
    >
      <span class="font-medium text-muted-foreground">Релизы на проверке:</span>
      <Button
        v-for="r in activeReleasesWithQa"
        :key="r.id"
        type="button"
        variant="outline"
        size="xs"
        :selected="selectedRelease === r.id"
        :aria-pressed="selectedRelease === r.id"
        :data-test="`qa-release-pill-${r.id}`"
        class="h-auto min-h-7 gap-1.5 rounded-full px-2.5 py-0.5 text-xs"
        :class="selectedRelease === r.id ? 'font-medium' : 'font-normal'"
        @click="pickRelease(selectedRelease === r.id ? ALL_RELEASES : r.id)"
      >
        <span class="truncate max-w-52">{{ r.version ? `${r.name} · ${r.version}` : r.name }}</span>
        <DevTag :tone="r.unverifiedCount > 0 ? 'warning' : 'success'" small>
          {{ r.unverifiedCount > 0 ? `${r.unverifiedCount} QA` : 'проверен' }}
        </DevTag>
      </Button>
    </div>

    <!-- Панель фильтров -->
    <div class="flex flex-wrap items-center gap-2" data-test="qa-filters">
      <DevSelect
        v-model="scopeProject"
        :options="projectOptions"
        aria-label="Фильтр по проекту"
        data-test="qa-filter-project"
        class="h-8 w-auto min-w-40 max-w-60 text-sm"
      />
      <DevSelect
        :model-value="selectedRelease"
        :options="releaseOptions"
        aria-label="Фильтр по релизу"
        data-test="qa-filter-release"
        class="h-8 w-auto min-w-44 max-w-64 text-sm"
        @update:model-value="pickRelease"
      />
      <div class="flex flex-wrap items-center gap-1.5" role="group" aria-label="Фильтр по окружению">
        <Button
          v-for="chip in ENV_CHIPS"
          :key="chip.key"
          type="button"
          variant="outline"
          size="xs"
          :selected="envFilter === chip.key"
          :aria-pressed="envFilter === chip.key"
          :data-test="`qa-env-filter-${chip.key}`"
          class="h-auto min-h-7 rounded-full px-2.5 py-0.5 text-xs"
          :class="envFilter === chip.key ? 'font-medium' : 'font-normal'"
          @click="envFilter = chip.key"
        >
          {{ chip.label }}
        </Button>
      </div>
      <Button
        v-if="hasActiveFilter"
        type="button"
        size="sm"
        variant="ghost"
        class="min-h-7 text-xs"
        data-test="qa-filters-reset"
        @click="resetFilters"
      >
        Сбросить
      </Button>
    </div>

    <p
      v-if="error"
      role="alert"
      class="flex items-center gap-3 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
      data-test="qa-error"
    >
      <span class="min-w-0 flex-1">{{ error }}</span>
      <Button type="button" size="sm" variant="outline" @click="load">Повторить</Button>
    </p>

    <div
      v-if="loading && !result"
      role="status"
      class="flex items-center justify-center gap-2 rounded-lg border border-border py-10 text-sm text-muted-foreground"
    >
      <Loader2 class="size-4 animate-spin" /> Загружаем очередь проверки…
    </div>

    <div
      v-else-if="visibleItems.length === 0"
      class="flex flex-col items-center gap-2 rounded-lg border border-border bg-card px-4 py-10 text-center"
      data-test="qa-empty"
    >
      <ShieldCheck class="size-7 text-status-success-icon" aria-hidden="true" />
      <p class="font-medium text-foreground">Нет задач, ожидающих проверки</p>
      <p class="text-xs text-muted-foreground">
        {{ hasActiveFilter ? 'По выбранным фильтрам очередь пуста.' : 'Все задачи разработки проверены или ещё в работе.' }}
      </p>
      <Button v-if="hasActiveFilter" type="button" size="sm" variant="outline" @click="resetFilters">Показать все</Button>
    </div>

    <ul v-else class="divide-y divide-border rounded-lg border border-border bg-card" data-test="qa-list">
      <li
        v-for="item in visibleItems"
        :key="item.id"
        :data-test="`qa-row-${item.id}`"
        class="flex flex-wrap items-center gap-x-4 gap-y-2.5 px-3.5 py-3 transition-colors hover:bg-accent/40"
      >
        <div class="min-w-0 flex-1 basis-64">
          <div class="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="link"
              size="xs"
              class="inline-block h-auto min-h-6 p-0 text-left text-sm font-medium whitespace-normal text-foreground underline-offset-2 hover:text-primary"
              :data-test="`qa-open-${item.id}`"
              @click="emit('open-record', item.id)"
            >
              <span class="mr-1.5 font-mono text-xs text-muted-foreground">{{ item.key }}</span>
              <span class="break-words">{{ item.title }}</span>
            </Button>
          </div>

          <div class="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-muted-foreground">
            <span v-if="item.projectName">{{ item.projectName }}</span>
            <span v-if="item.releaseTitle" class="text-foreground/80">Релиз: {{ item.releaseTitle }}</span>
            <span>{{ item.assignees.length ? item.assignees.map((a) => a.name).join(', ') : 'без исполнителя' }}</span>
            <span v-if="item.statusName || item.columnName">{{ item.statusName ?? item.columnName }}</span>
          </div>
        </div>

        <div class="flex flex-wrap items-center gap-1.5">
          <DevTag
            v-if="item.severity"
            :tone="severityTone(item.severity).tone"
            :dot="severityTone(item.severity).dot"
            :data-test="`qa-severity-${item.id}`"
          >
            {{ severityLabel(item.severity) }}
          </DevTag>

          <DevTag
            v-if="item.returnCount > 0"
            tone="danger"
            :title="`Задачу возвращали ${item.returnCount} ${plural(item.returnCount, 'раз', 'раза', 'раз')}`"
            :data-test="`qa-returns-${item.id}`"
          >
            возврат ×{{ item.returnCount }}
          </DevTag>

          <DevTag
            :tone="envBadge(item).tone"
            :title="envBadge(item).title"
            :data-test="`qa-env-${item.id}`"
          >
            {{ envBadge(item).label }}
          </DevTag>

          <DevTag
            :tone="waitingTone(item)"
            :title="item.waitingSince ? `На проверке с ${new Date(item.waitingSince).toLocaleString('ru-RU')}` : 'Время ожидания'"
            :data-test="`qa-wait-${item.id}`"
          >
            <Clock class="mr-0.5 inline size-3" aria-hidden="true" />
            {{ formatWaiting(item.waitingHours) }}
          </DevTag>
        </div>

        <div class="flex shrink-0 items-center gap-1.5">
          <Button
            type="button"
            variant="default"
            size="sm"
            class="min-h-8 disabled:pointer-events-auto [&_svg:not(.v5b-glass-icon)]:size-3.5"
            :disabled="!item.canChange || busyId !== null"
            :title="item.canChange ? 'Принять задачу и перевести в выполненные' : 'Нет права менять статус этой задачи'"
            :data-test="`qa-approve-${item.id}`"
            @click="approve(item)"
          >
            <Loader2 v-if="busyId === item.id" class="size-3.5 animate-spin" />
            <Check v-else class="size-3.5" />
            Принять
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            class="min-h-8 disabled:pointer-events-auto [&_svg:not(.v5b-glass-icon)]:size-3.5"
            :disabled="!item.canChange || busyId !== null"
            :title="item.canChange ? 'Вернуть задачу в работу с причиной' : 'Нет права менять статус этой задачи'"
            :data-test="`qa-return-${item.id}`"
            @click="returnToWork(item)"
          >
            <RotateCcw class="size-3.5" />
            Вернуть
          </Button>
        </div>
      </li>
    </ul>

    <DevReturnReasonDialog ref="returnDialog" />
  </section>
</template>
