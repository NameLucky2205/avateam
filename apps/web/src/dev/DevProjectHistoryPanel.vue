<script setup lang="ts">
// Панель проектной истории и сравнения снимков плана «План тогда / План сейчас» (GitLab #345).

import { computed, ref, watch } from 'vue';
import {
  api,
  type ProjectHistoryItem,
  type ProjectHistoryKind,
  type ProjectSnapshotDiffResult,
  type ProjectSnapshotItem,
} from '../api';
import { CalendarClock, Flag, History, Loader2, Save } from '@/components/icons';
import { Button } from '@/components/ui/button';
import DevSelect from './DevSelect.vue';
import { dayWithYear } from './dev-dates';
import { PHONE_ROW } from './phone-row';
import { HISTORY_KIND_LABELS, deltaBadgeClass, formatDeltaDays } from './project-health';
import { t } from '@/i18n';

const props = defineProps<{
  projectId: number;
}>();

type HistoryFilterKey = 'all' | 'shifts' | 'milestones' | 'owner' | 'scope' | 'updates';

const HISTORY_FILTERS: ReadonlyArray<{
  key: HistoryFilterKey;
  label: string;
  kinds?: readonly ProjectHistoryKind[];
}> = [
  { key: 'all', label: t('Все') },
  { key: 'shifts', label: t('Сдвиги сроков'), kinds: ['due_shift', 'start_shift'] },
  { key: 'milestones', label: t('Вехи'), kinds: ['milestone_shift'] },
  { key: 'owner', label: t('Владелец'), kinds: ['owner_change'] },
  { key: 'scope', label: t('Состав'), kinds: ['scope_change'] },
  { key: 'updates', label: t('Апдейты'), kinds: ['update', 'snapshot'] },
];

const activeFilter = ref<HistoryFilterKey>('all');
const historyItems = ref<ProjectHistoryItem[]>([]);
const historyLoading = ref(false);
const historyError = ref('');

const snapshots = ref<ProjectSnapshotItem[]>([]);
const snapshotsLoading = ref(false);
const newSnapshotLabel = ref('');
const savingSnapshot = ref(false);
const snapshotError = ref('');

const fromSnapshotId = ref<number | null>(null);
const toTarget = ref<string>('now');
const diffResult = ref<ProjectSnapshotDiffResult | null>(null);
const diffLoading = ref(false);
const diffError = ref('');

const selectedFilterDef = computed(
  () => HISTORY_FILTERS.find((f) => f.key === activeFilter.value) ?? HISTORY_FILTERS[0]!,
);
const fromSnapshotOptions = computed<Array<{ value: number | null; label: string }>>(() =>
  snapshots.value.map((s) => ({ value: s.id, label: `${s.label} (${dayWithYear(s.createdAt)})` })),
);
const toTargetOptions = computed<Array<{ value: string; label: string }>>(() => [
  { value: 'now', label: t('План сейчас (живой)') },
  ...snapshots.value.map((s) => ({ value: String(s.id), label: `${s.label} (${dayWithYear(s.createdAt)})` })),
]);

async function loadHistory(): Promise<void> {
  if (!props.projectId || !api.devProjectUpdates?.listHistory) return;
  historyLoading.value = true;
  historyError.value = '';
  try {
    const res = await api.devProjectUpdates.listHistory(props.projectId, {
      kinds: selectedFilterDef.value.kinds,
      limit: 100,
    });
    historyItems.value = res.items;
  } catch (e) {
    historyError.value = e instanceof Error ? e.message : t('Не удалось загрузить историю проекта');
  } finally {
    historyLoading.value = false;
  }
}

async function loadDiff(): Promise<void> {
  if (!props.projectId || fromSnapshotId.value == null || !api.devProjectUpdates?.diffSnapshots) {
    diffResult.value = null;
    return;
  }
  diffLoading.value = true;
  diffError.value = '';
  try {
    const parsedTo: number | 'now' = toTarget.value === 'now' ? 'now' : Number(toTarget.value);
    diffResult.value = await api.devProjectUpdates.diffSnapshots(
      props.projectId,
      fromSnapshotId.value,
      parsedTo,
    );
  } catch (e) {
    diffError.value = e instanceof Error ? e.message : t('Не удалось сравнить снимки плана');
    diffResult.value = null;
  } finally {
    diffLoading.value = false;
  }
}

async function loadSnapshots(): Promise<void> {
  if (!props.projectId || !api.devProjectUpdates?.listSnapshots) return;
  snapshotsLoading.value = true;
  try {
    const res = await api.devProjectUpdates.listSnapshots(props.projectId);
    snapshots.value = res.items;
    if (res.items.length > 0) {
      const stillExists = res.items.some((s) => s.id === fromSnapshotId.value);
      if (!stillExists) {
        // По умолчанию сравниваем самый ранний (базовый) снимок с текущим планом.
        fromSnapshotId.value = res.items[res.items.length - 1]!.id;
        toTarget.value = 'now';
      }
      await loadDiff();
    } else {
      fromSnapshotId.value = null;
      diffResult.value = null;
    }
  } catch (e) {
    snapshotError.value = e instanceof Error ? e.message : t('Не удалось загрузить снимки плана');
  } finally {
    snapshotsLoading.value = false;
  }
}

async function saveSnapshot(): Promise<void> {
  if (savingSnapshot.value || !api.devProjectUpdates?.createSnapshot) return;
  const label = newSnapshotLabel.value.trim() || t('Снимок {v0}', { v0: dayWithYear(new Date().toISOString()) });
  savingSnapshot.value = true;
  snapshotError.value = '';
  try {
    const created = await api.devProjectUpdates.createSnapshot(props.projectId, label);
    newSnapshotLabel.value = '';
    await Promise.all([loadSnapshots(), loadHistory()]);
    if (snapshots.value.length === 1) {
      fromSnapshotId.value = created.id;
      toTarget.value = 'now';
      await loadDiff();
    }
  } catch (e) {
    snapshotError.value = e instanceof Error ? e.message : t('Не удалось сохранить снимок плана');
  } finally {
    savingSnapshot.value = false;
  }
}

function formatPlanDate(v: string | null | undefined): string {
  return v ? dayWithYear(v) : t('не задан');
}

watch(() => props.projectId, () => {
  fromSnapshotId.value = null;
  toTarget.value = 'now';
  diffResult.value = null;
  void loadSnapshots();
  void loadHistory();
}, { immediate: true });

watch(activeFilter, () => { void loadHistory(); });
watch([fromSnapshotId, toTarget], () => { void loadDiff(); });
</script>

<template>
  <div class="space-y-4 p-3" data-test="dev-project-history-panel">
    <!-- Блок «План тогда / План сейчас» -->
    <section
      class="space-y-2.5 rounded-lg border border-border bg-background/50 p-2.5"
      data-test="plan-comparison-section"
    >
      <div class="flex items-center justify-between gap-2">
        <div class="flex items-center gap-1.5 text-xs font-medium">
          <CalendarClock class="size-3.5 text-muted-foreground" /> {{ t('План тогда / План сейчас') }} </div>
        <span class="text-xs text-muted-foreground"> {{ t('снимков:') }} {{ snapshots.length }}
        </span>
      </div>

      <!-- Сохранение нового снимка -->
      <form class="flex items-center gap-1.5" @submit.prevent="saveSnapshot">
        <input
          v-model="newSnapshotLabel"
          type="text"
          data-test="snapshot-label-input"
          :placeholder="t('Название снимка (напр. Старт Q1)')"
          class="h-7 min-w-0 flex-1 rounded-md border border-border bg-background px-2 text-xs outline-none focus:border-primary"
        />
        <Button
          type="submit"
          variant="outline"
          size="xs"
          :disabled="savingSnapshot"
          data-test="save-snapshot-btn"
          class="h-7 shrink-0 gap-1 rounded-md px-2.5 text-xs shadow-none [&_svg:not(.v5b-glass-icon)]:size-3"
        >
          <Loader2 v-if="savingSnapshot" class="size-3 animate-spin" />
          <Save v-else class="size-3" /> {{ t('Сохранить снимок плана') }} </Button>
      </form>

      <p v-if="snapshotError" role="alert" class="text-xs text-destructive">{{ snapshotError }}</p>

      <div v-if="snapshotsLoading && !snapshots.length" class="flex items-center gap-2 py-2 text-xs text-muted-foreground">
        <Loader2 class="size-3.5 animate-spin" /> {{ t('Загружаю снимки…') }} </div>

      <p v-else-if="!snapshots.length" data-test="snapshots-empty" class="text-xs text-muted-foreground"> {{ t('Сохраните снимок плана, чтобы сравнивать исходные сроки, вехи и объём задач с текущим состоянием.') }} </p>

      <template v-else>
        <!-- Выбор Снимка А («тогда») и Снимка Б / «Сейчас» -->
        <div class="grid grid-cols-2 gap-1.5 text-xs">
          <div class="space-y-1">
            <span class="block text-xs text-muted-foreground">{{ t('Снимок А («тогда»)') }}</span>
            <DevSelect
              v-model="fromSnapshotId"
              :options="fromSnapshotOptions"
              :aria-label="t('Снимок А («тогда»)')"
              data-test="snapshot-from-select"
              class="h-7 w-full border-control bg-background px-2 text-xs shadow-none"
            />
          </div>
          <div class="space-y-1">
            <span class="block text-xs text-muted-foreground">{{ t('Сравнить с («сейчас»)') }}</span>
            <DevSelect
              v-model="toTarget"
              :options="toTargetOptions"
              :aria-label="t('Сравнить с («сейчас»)')"
              data-test="snapshot-to-select"
              class="h-7 w-full border-control bg-background px-2 text-xs shadow-none"
            />
          </div>
        </div>

        <div v-if="diffLoading" class="flex items-center gap-2 py-2 text-xs text-muted-foreground">
          <Loader2 class="size-3.5 animate-spin" /> {{ t('Сверяю планы…') }} </div>
        <p v-else-if="diffError" class="text-xs text-destructive">{{ diffError }}</p>

        <!-- Таблица сравнения «тогда vs сейчас» -->
        <div
          v-else-if="diffResult"
          data-test="snapshot-diff-view"
          class="space-y-2 rounded-md border border-border bg-card p-2 text-xs"
        >
          <!-- Срок проекта -->
          <div class="flex flex-wrap items-center justify-between gap-1 border-b border-border/60 pb-1.5" data-test="diff-deadline-row">
            <span class="text-muted-foreground">{{ t('Срок проекта') }}</span>
            <div class="flex flex-wrap items-center gap-1.5">
              <span>{{ formatPlanDate(diffResult.diff.deadline.dueBefore) }}</span>
              <span class="text-muted-foreground">→</span>
              <span class="font-medium">{{ formatPlanDate(diffResult.diff.deadline.dueAfter) }}</span>
              <span
                v-if="diffResult.diff.deadline.deltaDays != null"
                data-test="diff-deadline-delta"
                class="rounded-full px-1.5 py-0.5 text-xs font-medium tabular-nums"
                :class="deltaBadgeClass(diffResult.diff.deadline.deltaDays)"
              >
                {{ formatDeltaDays(diffResult.diff.deadline.deltaDays) }}
              </span>
            </div>
          </div>

          <!-- Владелец проекта -->
          <div class="flex flex-wrap items-center justify-between gap-1 border-b border-border/60 pb-1.5" data-test="diff-owner-row">
            <span class="text-muted-foreground">{{ t('Ответственный') }}</span>
            <div class="flex flex-wrap items-center gap-1.5">
              <template v-if="diffResult.diff.owner.changed">
                <span>{{ diffResult.diff.owner.ownerBefore.name ?? t('не назначен') }}</span>
                <span class="text-muted-foreground">→</span>
                <span class="font-medium text-status-warning-fg">
                  {{ diffResult.diff.owner.ownerAfter.name ?? t('не назначен') }}
                </span>
              </template>
              <span v-else>{{ diffResult.diff.owner.ownerAfter.name ?? t('не назначен') }}</span>
            </div>
          </div>

          <!-- Объём и выполнение задач -->
          <div class="space-y-1 border-b border-border/60 pb-1.5" data-test="diff-scope-row">
            <div class="flex flex-wrap items-center justify-between gap-1">
              <span class="text-muted-foreground">{{ t('Задачи (готово / всего)') }}</span>
              <div class="flex items-center gap-1.5 tabular-nums">
                <span>{{ diffResult.diff.scope.doneBefore }}/{{ diffResult.diff.scope.tasksBefore }}</span>
                <span class="text-muted-foreground">→</span>
                <span class="font-medium">{{ diffResult.diff.scope.doneAfter }}/{{ diffResult.diff.scope.tasksAfter }}</span>
                <span
                  v-if="diffResult.diff.scope.tasksDelta !== 0"
                  class="rounded bg-muted px-1.5 py-0.5 text-xs"
                > {{ t('объём') }} {{ diffResult.diff.scope.tasksDelta > 0 ? `+${diffResult.diff.scope.tasksDelta}` : diffResult.diff.scope.tasksDelta }}
                </span>
              </div>
            </div>

            <div
              v-if="diffResult.diff.scope.addedTasks.length"
              data-test="diff-added-tasks"
              class="text-xs text-status-success-fg"
            > {{ t('+ Добавлены (') }}{{ diffResult.diff.scope.addedTasks.length }}):
              {{ diffResult.diff.scope.addedTasks.slice(0, 5).map((t) => t.title).join(', ') }}<span v-if="diffResult.diff.scope.addedTasks.length > 5">…</span>
            </div>
            <div
              v-if="diffResult.diff.scope.removedTasks.length"
              data-test="diff-removed-tasks"
              class="text-xs text-muted-foreground"
            > {{ t('− Убраны (') }}{{ diffResult.diff.scope.removedTasks.length }}):
              {{ diffResult.diff.scope.removedTasks.slice(0, 5).map((t) => t.title).join(', ') }}<span v-if="diffResult.diff.scope.removedTasks.length > 5">…</span>
            </div>
          </div>

          <!-- Вехи и спринты -->
          <div class="space-y-1" data-test="diff-milestones-row">
            <div class="flex items-center justify-between text-muted-foreground">
              <span class="flex items-center gap-1"><Flag class="size-3" /> {{ t('Вехи и спринты') }}</span>
              <span> {{ t('сдвинуто:') }} {{ diffResult.diff.milestones.shifted.length }}{{ t(', новых:') }} {{ diffResult.diff.milestones.added.length }}
              </span>
            </div>
            <ul v-if="diffResult.diff.milestones.shifted.length" class="space-y-1" data-test="diff-shifted-milestones">
              <li
                v-for="m in diffResult.diff.milestones.shifted"
                :key="m.boardId"
                class="flex flex-wrap items-center justify-between gap-1 rounded bg-muted/60 px-2 py-1 text-xs"
              >
                <span class="font-medium">{{ m.name }}</span>
                <span class="flex items-center gap-1 tabular-nums">
                  <span>{{ formatPlanDate(m.endsOnBefore ?? m.startsOnBefore) }}</span>
                  <span class="text-muted-foreground">→</span>
                  <span>{{ formatPlanDate(m.endsOnAfter ?? m.startsOnAfter) }}</span>
                  <span
                    v-if="m.deltaDays != null"
                    class="rounded-full px-1.5 py-0.5 text-xs"
                    :class="deltaBadgeClass(m.deltaDays)"
                  >
                    {{ formatDeltaDays(m.deltaDays) }}
                  </span>
                </span>
              </li>
            </ul>
            <p
              v-else-if="!diffResult.diff.milestones.added.length && !diffResult.diff.milestones.removed.length"
              class="text-xs text-muted-foreground"
            > {{ t('Даты вех и спринтов не сдвигались.') }} </p>
          </div>
        </div>
      </template>
    </section>

    <!-- Лента истории проекта -->
    <section class="space-y-2.5" data-test="project-history-section">
      <div class="flex items-center gap-1.5 text-xs font-medium">
        <History class="size-3.5 text-muted-foreground" /> {{ t('История изменений проекта') }} </div>

      <div class="flex flex-wrap gap-1" :class="PHONE_ROW" role="tablist" :aria-label="t('Фильтр событий проекта')">
        <Button
          v-for="f in HISTORY_FILTERS"
          :key="f.key"
          type="button"
          variant="secondary"
          size="xs"
          role="tab"
          :selected="activeFilter === f.key"
          :aria-selected="activeFilter === f.key"
          :data-test="`history-filter-${f.key}`"
          class="h-auto min-h-6 rounded-full px-2.5 py-0.5 text-xs motion-safe:active:translate-y-0"
          :class="activeFilter === f.key
            ? 'font-medium'
            : 'font-normal text-muted-foreground hover:text-foreground'"
          @click="activeFilter = f.key"
        >
          {{ f.label }}
        </Button>
      </div>

      <div v-if="historyLoading" class="flex items-center gap-2 py-3 text-xs text-muted-foreground">
        <Loader2 class="size-3.5 animate-spin" /> {{ t('Загружаю события проекта…') }} </div>
      <p v-else-if="historyError" class="text-xs text-destructive">{{ historyError }}</p>
      <p
        v-else-if="!historyItems.length"
        data-test="project-history-empty"
        class="py-2 text-xs text-muted-foreground"
      > {{ t('Событий выбранной категории пока нет. Переносы сроков, сдвиги вех, смена ответственного и изменения состава записываются сюда автоматически.') }} </p>
      <ul v-else class="space-y-2" data-test="project-history-feed">
        <li
          v-for="item in historyItems"
          :key="item.id"
          data-test="project-history-item"
          class="rounded-md border border-border/80 px-2.5 py-2 text-xs"
        >
          <div class="flex flex-wrap items-center justify-between gap-1 text-xs text-muted-foreground">
            <span class="rounded bg-muted px-1.5 py-0.5 font-medium text-foreground/80">
              {{ HISTORY_KIND_LABELS[item.kind] ? t(HISTORY_KIND_LABELS[item.kind]) : item.kind }}
            </span>
            <span>
              <template v-if="item.actorName">{{ item.actorName }} · </template>{{ dayWithYear(item.createdAt) }}
            </span>
          </div>
          <p class="mt-1 text-foreground">{{ item.summary }}</p>
        </li>
      </ul>
    </section>
  </div>
</template>
