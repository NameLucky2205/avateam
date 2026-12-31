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
  type QaQueueSummary,
} from '../api';
import { openConfirmDialog } from '@/lib/confirm-dialog';
import { withOpenChildrenConsent } from '../records/open-children-consent';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/sonner';
import {
  Check, Clock, Loader2, RefreshCw, RotateCcw, ShieldCheck,
} from '@/components/icons';
import DevReturnReasonDialog from './DevReturnReasonDialog.vue';
import DevSelect from './DevSelect.vue';
import DevTag from './DevTag.vue';
import { severityTone, type DevTone } from './dev-tones';
import { PHONE_ROW } from './phone-row';
import { t, intlLocale, tp } from '@/i18n';

const props = defineProps<{
  /** Открытый проект; null — все проекты. */
  projectId: number | null;
  /** Выбранный продукт в полосе продуктов; передаётся на сервер (#740). */
  productId?: number | null;
  /** Проекты выбранной группы полосы продуктов (внешние / без продукта); null — все. */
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

const defaultProject = computed<'all' | number>(() => props.projectId ?? ALL_PROJECTS);
const scopeProject = ref<'all' | number>(defaultProject.value);
const selectedRelease = ref<'all' | number>(props.initialReleaseId ?? ALL_RELEASES);
const envFilter = ref<'all' | QaEnvironment>('all');

const loading = ref(false);
const error = ref('');
const result = ref<QaQueueResult | null>(null);
const busyId = ref<number | null>(null);
const returnDialog = ref<InstanceType<typeof DevReturnReasonDialog> | null>(null);

let generation = 0;

const projectIdsKey = computed<string | null>(() =>
  props.projectIds == null ? null : [...props.projectIds].sort((a, b) => a - b).join(','),
);

watch(() => props.projectId, (next) => {
  scopeProject.value = next ?? ALL_PROJECTS;
});

watch(() => props.initialReleaseId, (next) => {
  selectedRelease.value = next ?? ALL_RELEASES;
});

watch([() => props.productId, projectIdsKey], ([nextProduct, nextIds], [prevProduct, prevIds]) => {
  if (nextProduct === prevProduct && nextIds === prevIds) return;
  if (scopeProject.value !== defaultProject.value) scopeProject.value = defaultProject.value;
  if (selectedRelease.value !== ALL_RELEASES) pickRelease(ALL_RELEASES);
});

async function load(): Promise<void> {
  const current = ++generation;
  loading.value = true;
  error.value = '';
  try {
    const useProductScope = scopeProject.value === ALL_PROJECTS && selectedRelease.value === ALL_RELEASES;
    const effectiveProductId = useProductScope && props.productId != null ? props.productId : null;
    const effectiveProjectIds = useProductScope && effectiveProductId == null && props.projectId == null && props.projectIds != null
      ? props.projectIds
      : null;
    const data = await api.devQa.list({
      projectId: scopeProject.value === ALL_PROJECTS ? null : scopeProject.value,
      ...(effectiveProductId != null ? { productId: effectiveProductId } : {}),
      ...(effectiveProjectIds != null ? { projectIds: effectiveProjectIds } : {}),
      releaseId: selectedRelease.value === ALL_RELEASES ? null : selectedRelease.value,
    });
    if (current !== generation) return;
    result.value = data;
  } catch (e) {
    if (current !== generation) return;
    error.value = e instanceof Error ? e.message : t('Не удалось загрузить очередь проверки');
  } finally {
    if (current === generation) loading.value = false;
  }
}

watch(
  [scopeProject, selectedRelease, () => props.productId, projectIdsKey, () => props.changedAt],
  () => { void load(); },
  { immediate: true },
);

function pickRelease(val: 'all' | number): void {
  selectedRelease.value = val;
  emit('release-change', val === ALL_RELEASES ? null : val);
}

const scopedItems = computed<QaQueueItem[]>(() => result.value?.items ?? []);

const visibleItems = computed<QaQueueItem[]>(() => {
  if (envFilter.value === 'all') return scopedItems.value;
  return scopedItems.value.filter((item) => item.environment === envFilter.value);
});

const EMPTY_SUMMARY: QaQueueSummary = { total: 0, overdue: 0, byEnv: { prod: 0, staging: 0, test: 0, none: 0 } };
const summary = computed<QaQueueSummary>(() => result.value?.summary ?? EMPTY_SUMMARY);
const loadedCount = computed(() => scopedItems.value.length);
const totalCount = computed(() => result.value?.total ?? summary.value.total);
const isTruncated = computed(() => result.value?.truncated === true || totalCount.value > loadedCount.value);

const projectOptions = computed<Array<{ value: 'all' | number; label: string }>>(() => {
  const list = result.value?.projects ?? [];
  const opts: Array<{ value: 'all' | number; label: string }> = [
    { value: ALL_PROJECTS, label: t('Все проекты') },
  ];
  for (const p of list) opts.push({ value: p.id, label: p.name });
  if (typeof scopeProject.value === 'number' && !opts.some((o) => o.value === scopeProject.value)) {
    opts.push({ value: scopeProject.value, label: t('Проект #{v0}', { v0: scopeProject.value }) });
  }
  return opts;
});

const releaseOptions = computed<Array<{ value: 'all' | number; label: string }>>(() => {
  const list = result.value?.releases ?? [];
  const opts: Array<{ value: 'all' | number; label: string }> = [
    { value: ALL_RELEASES, label: t('Все релизы') },
  ];
  for (const r of list) {
    const title = r.version ? `${r.name} · ${r.version}` : r.name;
    const qaSuffix = r.unverifiedCount > 0 ? t(' ({v0} на проверке)', { v0: r.unverifiedCount }) : '';
    opts.push({ value: r.id, label: `${title}${qaSuffix}` });
  }
  if (typeof selectedRelease.value === 'number' && !opts.some((o) => o.value === selectedRelease.value)) {
    opts.push({ value: selectedRelease.value, label: t('Релиз #{v0}', { v0: selectedRelease.value }) });
  }
  return opts;
});

const activeReleasesWithQa = computed(() =>
  (result.value?.releases ?? []).filter((r) => r.unverifiedCount > 0 || r.id === selectedRelease.value),
);

const ENV_CHIPS: ReadonlyArray<{ key: 'all' | QaEnvironment; label: string }> = [
  { key: 'all', label: t('Все окружения') },
  { key: 'staging', label: 'staging' },
  { key: 'test', label: 'test' },
  { key: 'prod', label: 'prod' },
  { key: 'none', label: t('нет выкладки') },
];

function formatWaiting(hours: number): string {
  if (hours < 1) return t('< 1 ч');
  if (hours < 24) return t('{v0} ч', { v0: Math.round(hours) });
  const days = Math.floor(hours / 24);
  const rem = Math.round(hours - days * 24);
  return rem > 0 ? t('{v0} дн. {v1} ч', { v0: days, v1: rem }) : t('{v0} дн.', { v0: days });
}

function waitingTone(item: QaQueueItem): DevTone {
  if (item.overdue) return 'danger';
  if (item.waitingHours >= 8) return 'warning';
  return 'neutral';
}

function envBadge(item: QaQueueItem): { label: string; tone: DevTone; title: string } {
  const failed = item.deployStatus === 'failed';
  if (item.environment === 'none') {
    return { label: t('нет выкладки'), tone: 'neutral', title: t('Выкладка кода не зафиксирована') };
  }
  const baseLabel = item.environment;
  const label = failed ? t('{v0} · сбой', { v0: baseLabel }) : baseLabel;
  const tone: DevTone = failed
    ? 'danger'
    : item.environment === 'prod'
      ? 'success'
      : item.environment === 'staging'
        ? 'info'
        : 'amber';
  const namePart = item.environmentName ? t('Окружение: {v0}', { v0: item.environmentName }) : t('Окружение: {v0}', { v0: baseLabel });
  const atPart = item.deployedAt ? ` · ${new Date(item.deployedAt).toLocaleString(intlLocale())}` : '';
  return { label, tone, title: `${namePart}${atPart}` };
}

function resetFilters(): void {
  scopeProject.value = defaultProject.value;
  pickRelease(ALL_RELEASES);
  envFilter.value = 'all';
}

const hasActiveFilter = computed(() =>
  scopeProject.value !== defaultProject.value || selectedRelease.value !== ALL_RELEASES || envFilter.value !== 'all',
);

async function approve(item: QaQueueItem): Promise<void> {
  if (busyId.value !== null || !item.canChange) return;
  busyId.value = item.id;
  try {
    const res = await withOpenChildrenConsent(
      (closeChildren) => api.devQa.approve(item.id, closeChildren ? { closeChildren: true } : {}),
      (message) => openConfirmDialog({
        title: t('Закрыть «{v0}» вместе с подзадачами?', { v0: item.title }),
        message,
        confirmLabel: t('Закрыть вместе'),
      }),
    );
    if (!res) return;
    toast.success(t('Задача {v0} принята', { v0: item.key }));
    emit('changed');
    await load();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось принять задачу'));
  } finally {
    busyId.value = null;
  }
}

async function returnToWork(item: QaQueueItem): Promise<void> {
  if (busyId.value !== null || !item.canChange) return;
  const answer = await returnDialog.value?.ask(t('Возврат задачи {v0} «{v1}» с проверки', { v0: item.key, v1: item.title }));
  if (!answer) return;
  busyId.value = item.id;
  try {
    await api.devQa.returnTask(item.id, {
      returnReason: answer.returnReason,
      returnNote: answer.returnNote,
    });
    toast.success(t('Задача {v0} возвращена в работу', { v0: item.key }));
    emit('changed');
    await load();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось вернуть задачу'));
  } finally {
    busyId.value = null;
  }
}
</script>

<template>
  <section
    class="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pb-5 text-sm"
    :aria-label="t('Очередь проверки QA')"
    data-test="qa-queue-view"
  >
    <header class="flex flex-wrap items-start justify-between gap-3" :class="PHONE_ROW">
      <div class="min-w-0">
        <h2 class="flex items-center gap-2 text-lg font-semibold text-foreground">
          <ShieldCheck class="size-5 shrink-0 text-primary" aria-hidden="true" />
          <span>{{ t('Проверка') }}</span>
        </h2>
        <p class="text-xs text-muted-foreground"> {{ t('Очередь задач на проверке QA и готовность релизов к выпуску') }} </p>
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
        <RefreshCw class="size-3.5" :class="loading && 'animate-spin'" /> {{ t('Обновить') }} </Button>
    </header>

    <!-- Сводка по очереди -->
    <div class="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6" data-test="qa-summary">
      <div class="rounded-lg border border-border bg-card px-3 py-2">
        <p class="text-xs text-muted-foreground">{{ t('Всего на проверке') }}</p>
        <p class="mt-0.5 text-lg font-semibold tabular-nums text-foreground" data-test="qa-summary-total">{{ summary.total }}</p>
      </div>
      <div class="rounded-lg border border-border bg-card px-3 py-2">
        <p class="text-xs text-muted-foreground">{{ t('Ждут > 24 ч') }}</p>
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
        <p class="text-xs text-muted-foreground">{{ t('нет выкладки') }}</p>
        <p class="mt-0.5 text-lg font-semibold tabular-nums text-foreground">{{ summary.byEnv.none }}</p>
      </Button>
    </div>

    <!-- Готовность релизов к выпуску (быстрый фильтр по релизу) -->
    <div
      v-if="activeReleasesWithQa.length > 0"
      class="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-xs"
      data-test="qa-releases-bar"
    >
      <span class="font-medium text-muted-foreground">{{ t('Релизы на проверке:') }}</span>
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
          {{ r.unverifiedCount > 0 ? `${r.unverifiedCount} QA` : t('проверен') }}
        </DevTag>
      </Button>
    </div>

    <!-- Панель фильтров -->
    <div class="flex flex-wrap items-center gap-2" data-test="qa-filters">
      <DevSelect
        v-model="scopeProject"
        :options="projectOptions"
        :aria-label="t('Фильтр по проекту')"
        data-test="qa-filter-project"
        class="h-8 w-auto min-w-40 max-w-60 text-sm"
      />
      <DevSelect
        :model-value="selectedRelease"
        :options="releaseOptions"
        :aria-label="t('Фильтр по релизу')"
        data-test="qa-filter-release"
        class="h-8 w-auto min-w-44 max-w-64 text-sm"
        @update:model-value="pickRelease"
      />
      <div class="flex flex-wrap items-center gap-1.5" role="group" :aria-label="t('Фильтр по окружению')">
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
      > {{ t('Сбросить') }} </Button>
    </div>

    <Banner v-if="error" tone="danger" data-test="qa-error">
      {{ error }}
      <template #actions>
        <Button type="button" size="sm" variant="outline" @click="load">{{ t('Повторить') }}</Button>
      </template>
    </Banner>

    <Banner v-if="isTruncated" tone="warning" data-test="qa-truncated">
      {{ t('Показаны первые {v0} из {v1} — уточните фильтр, чтобы увидеть остальные.', { v0: loadedCount, v1: totalCount }) }}
    </Banner>

    <div
      v-if="loading && !result"
      role="status"
      class="flex items-center justify-center gap-2 rounded-lg border border-border py-10 text-sm text-muted-foreground"
    >
      <Loader2 class="size-4 animate-spin" /> {{ t('Загружаем очередь проверки…') }} </div>

    <div
      v-else-if="visibleItems.length === 0"
      class="flex flex-col items-center gap-2 rounded-lg border border-border bg-card px-4 py-10 text-center"
      data-test="qa-empty"
    >
      <ShieldCheck class="size-7 text-status-success-icon" aria-hidden="true" />
      <p class="font-medium text-foreground">{{ t('Нет задач, ожидающих проверки') }}</p>
      <p class="text-xs text-muted-foreground">
        {{ hasActiveFilter ? t('По выбранным фильтрам очередь пуста.') : t('Все задачи разработки проверены или ещё в работе.') }}
      </p>
      <Button v-if="hasActiveFilter" type="button" size="sm" variant="outline" @click="resetFilters">{{ t('Показать все') }}</Button>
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
            <span v-if="item.releaseTitle" class="text-foreground/80">{{ t('Релиз:') }} {{ item.releaseTitle }}</span>
            <span>{{ item.assignees.length ? item.assignees.map((a) => a.name).join(', ') : t('без исполнителя') }}</span>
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
            :title="t('Задачу возвращали {v0} {v1}', { v0: item.returnCount, v1: tp(item.returnCount, ['раз', 'раза', 'раз'], ['time', 'times']) })"
            :data-test="`qa-returns-${item.id}`"
          > {{ t('возврат ×') }}{{ item.returnCount }}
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
            :title="item.waitingSince ? t('На проверке с {v0}', { v0: new Date(item.waitingSince).toLocaleString(intlLocale()) }) : t('Время ожидания')"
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
            :title="item.canChange ? t('Принять задачу и перевести в выполненные') : t('Нет права менять статус этой задачи')"
            :data-test="`qa-approve-${item.id}`"
            @click="approve(item)"
          >
            <Loader2 v-if="busyId === item.id" class="size-3.5 animate-spin" />
            <Check v-else class="size-3.5" /> {{ t('Принять') }} </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            class="min-h-8 disabled:pointer-events-auto [&_svg:not(.v5b-glass-icon)]:size-3.5"
            :disabled="!item.canChange || busyId !== null"
            :title="item.canChange ? t('Вернуть задачу в работу с причиной') : t('Нет права менять статус этой задачи')"
            :data-test="`qa-return-${item.id}`"
            @click="returnToWork(item)"
          >
            <RotateCcw class="size-3.5" /> {{ t('Вернуть') }} </Button>
        </div>
      </li>
    </ul>

    <DevReturnReasonDialog ref="returnDialog" />
  </section>
</template>
