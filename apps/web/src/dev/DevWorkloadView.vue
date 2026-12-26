<script setup lang="ts">
// Экран «Загрузка и прогноз»: загрузка команды и ИИ-агентов раздельно, недельная
// ёмкость с отпуском и дежурствами, переназначение перегруза в 1 клик, прогноз
// Монте-Карло R5 (P50 / P85), гистограмма релиза и моделирование «Что если»
// (GitLab #343, #344).

import { computed, onMounted, reactive, ref, watch } from 'vue';
import {
  api,
  type ActorKind,
  type AssigneeWorkloadForecast,
  type Board,
  type ReportSlice,
  type EffectiveCapacity,
  type ReleaseForecastResponse,
  type WorkloadForecastResponse,
} from '../api';
import { Button } from '@/components/ui/button';
import DevCapacityModal from './DevCapacityModal.vue';
import DevExportMenu from './DevExportMenu.vue';
import DevSelect from './DevSelect.vue';
import DevWhatIf from './DevWhatIf.vue';
import { createLatestGuard } from '../lib/latest';
import {
  AlertTriangle,
  ArrowRightLeft,
  Bot,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Flag,
  Loader2,
  SlidersHorizontal,
  Users,
} from '@/components/icons';
import { dayWithYear } from './dev-dates';
import { weekLoadText } from './report-labels';

const props = defineProps<{
  boards?: Board[];
  projectId?: number | null;
  /** Срез отчёта: загрузка и темп считаются по тем же задачам, что отчёт руководителя. */
  slice?: ReportSlice;
  discipline?: string | null;
}>();

const emit = defineEmits<{
  (e: 'open-record', id: number): void;
}>();

const activeActorKind = ref<ActorKind>('human');
const workload = ref<WorkloadForecastResponse | null>(null);
const releaseForecast = ref<ReleaseForecastResponse | null>(null);

const selectedReleaseBoardId = ref<string>('');
/** Сколько раз перечитали загрузку: после переназначения «Что если» считается заново. */
const loads = ref(0);

function reassignOptionsFor(fromUserId: number): Array<{ value: number | null; label: string }> {
  return humanTeammates.value
    .filter((h) => h.userId !== fromUserId)
    .map((mate) => ({
      value: mate.userId,
      label: `${mate.name} (${weekLoadText(mate.loadPct)}${mate.capacity.onVacation ? ', отпуск' : ''})`,
    }));
}

const releaseForecastOptions = computed<Array<{ value: string; label: string }>>(() =>
  (releaseForecast.value?.availableReleases ?? []).map((rel) => ({
    value: String(rel.boardId),
    label: `${rel.projectName ? `${rel.projectName} · ${rel.name}` : rel.name} (осталось: ${rel.openCount})`,
  })),
);

const loading = ref(false);
const error = ref('');
const actionMessage = ref('');
const actionError = ref('');

const expandedUsers = reactive(new Set<number>());
const reassignTargets = reactive<Record<number, number>>({});
const reassigningRecordId = ref<number | null>(null);

// Модальное окно настройки ёмкости исполнителя
const editingPerson = ref<AssigneeWorkloadForecast | null>(null);

const visibleActors = computed<AssigneeWorkloadForecast[]>(() => {
  if (!workload.value) return [];
  return activeActorKind.value === 'agent' ? workload.value.agents : workload.value.humans;
});

const exportCards = computed(() => visibleActors.value.flatMap(person => person.openTasks));
const incompleteActor = computed(() => visibleActors.value.find(person => person.openCount > person.openTasks.length));
const loadGuard = createLatestGuard();
const forecastGuard = createLatestGuard();
const forecastLoading = ref(false);
const humanTeammates = computed<AssigneeWorkloadForecast[]>(() => workload.value?.humans ?? []);

function capacityLabel(cap: EffectiveCapacity): string {
  if (cap.mode === 'hours') {
    const base = `${cap.weeklyHours} ч`;
    return cap.effectiveWeeklyHours !== cap.weeklyHours
      ? `${cap.effectiveWeeklyHours} из ${base}/нед.`
      : `${base}/нед.`;
  }
  const base = `${cap.weeklyTasks} зад.`;
  return cap.effectiveWeeklyTasks !== cap.weeklyTasks
    ? `${cap.effectiveWeeklyTasks} из ${base}/нед.`
    : `${base}/нед.`;
}

/** В отпуске на всю неделю или целиком на дежурстве ёмкости нет — делить открытые задачи не на что. */
const hasCapacity = (cap: EffectiveCapacity): boolean =>
  (cap.mode === 'hours' ? cap.effectiveWeeklyHours : cap.effectiveWeeklyTasks) > 0;

/** Ширина заливки полосы на шкале 0..150%, где отметка 100% находится на 66.67%. */
function loadBarFillPct(loadPct: number): number {
  return Math.max(0, Math.min(100, Math.round((loadPct / 150) * 100)));
}

function chanceBadgeClass(pct: number | null): string {
  if (pct == null) return 'bg-muted text-muted-foreground';
  if (pct >= 75) return 'bg-status-success-bg text-status-success-fg';
  if (pct >= 40) return 'bg-primary/10 text-primary';
  return 'bg-destructive/15 text-destructive';
}

function defaultTargetFor(fromUserId: number): number {
  const candidates = humanTeammates.value.filter((h) => h.userId !== fromUserId);
  const freest = [...candidates].sort((a, b) => Number(a.capacity.onVacation) - Number(b.capacity.onVacation) || a.loadPct - b.loadPct)[0];
  return freest?.userId ?? 0;
}

function toggleExpanded(person: AssigneeWorkloadForecast): void {
  if (expandedUsers.has(person.userId)) {
    expandedUsers.delete(person.userId);
    return;
  }
  expandedUsers.add(person.userId);
  const fallbackTarget = defaultTargetFor(person.userId);
  for (const t of person.openTasks) {
    if (!reassignTargets[t.id] && fallbackTarget > 0) {
      reassignTargets[t.id] = fallbackTarget;
    }
  }
}

async function loadAll(): Promise<void> {
  const ticket = loadGuard.begin();
  forecastGuard.invalidate();
  forecastLoading.value = false;
  loading.value = true;
  error.value = '';
  try {
    const projectId = props.projectId ?? undefined;
    const boardIdNum = selectedReleaseBoardId.value ? Number(selectedReleaseBoardId.value) : undefined;
    const [w, rel] = await Promise.all([
      api.devForecast.workload({ projectId, slice: props.slice, discipline: props.discipline }),
      api.devForecast.releaseForecast({ boardId: boardIdNum, projectId, slice: props.slice, discipline: props.discipline }),
    ]);

    if (!loadGuard.isCurrent(ticket)) return;
    workload.value = w;
    releaseForecast.value = rel;
    loads.value += 1;
    if (!selectedReleaseBoardId.value && rel.boardId != null) {
      selectedReleaseBoardId.value = String(rel.boardId);
    }
  } catch (e) {
    if (loadGuard.isCurrent(ticket)) error.value = e instanceof Error ? e.message : 'Не удалось загрузить загрузку и прогноз';
  } finally {
    if (loadGuard.isCurrent(ticket)) loading.value = false;
  }
}

async function reloadReleaseForecast(): Promise<void> {
  const ticket = forecastGuard.begin();
  forecastLoading.value = true;
  actionError.value = '';
  try {
    const boardIdNum = selectedReleaseBoardId.value ? Number(selectedReleaseBoardId.value) : undefined;
    const result = await api.devForecast.releaseForecast({
      boardId: boardIdNum,
      projectId: props.projectId ?? undefined,
      slice: props.slice, discipline: props.discipline,
    });
    if (forecastGuard.isCurrent(ticket)) releaseForecast.value = result;
  } catch (e) {
    if (forecastGuard.isCurrent(ticket)) actionError.value = e instanceof Error ? e.message : 'Не удалось обновить прогноз релиза';
  } finally {
    if (forecastGuard.isCurrent(ticket)) forecastLoading.value = false;
  }
}

async function handleReassign(recordId: number, fromUserId: number): Promise<void> {
  const toUserId = Number(reassignTargets[recordId] || 0);
  if (!toUserId || toUserId === fromUserId) return;
  reassigningRecordId.value = recordId;
  actionError.value = '';
  actionMessage.value = '';
  try {
    await api.devForecast.reassign({ recordId, fromUserId, toUserId });
    const targetName = humanTeammates.value.find((h) => h.userId === toUserId)?.name ?? `#${toUserId}`;
    actionMessage.value = `Задача #${recordId} переназначена на ${targetName}`;
    await loadAll();
  } catch (e) {
    actionError.value = e instanceof Error ? e.message : 'Не удалось переназначить задачу';
  } finally {
    reassigningRecordId.value = null;
  }
}

function openCapacityModal(person: AssigneeWorkloadForecast): void {
  editingPerson.value = person;
}

async function onCapacitySaved(): Promise<void> {
  editingPerson.value = null;
  await loadAll();
}

watch(() => props.projectId, () => {
  selectedReleaseBoardId.value = '';
  void loadAll();
});
// Сменили срез — загрузку пересчитываем, выбранную доску релиза не сбрасываем.
watch([() => props.slice, () => props.discipline], () => { void loadAll(); });
onMounted(() => { void loadAll(); });
</script>

<template>
  <div class="space-y-4" data-test="dev-workload-view">
    <div v-if="loading && !workload" class="flex items-center gap-2 p-6 text-sm text-muted-foreground">
      <Loader2 class="size-4 animate-spin" /> Рассчитываем загрузку и прогноз Монте-Карло…
    </div>

    <div
      v-else-if="error"
      role="alert"
      class="flex items-center gap-3 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
    >
      <span class="min-w-0 flex-1">{{ error }}</span>
      <Button
        type="button"
        variant="outline"
        size="xs"
        class="h-auto shrink-0 rounded-md border-destructive/40 bg-transparent px-2 py-0.5 text-xs font-normal text-destructive shadow-none hover:border-destructive/60 hover:bg-destructive/10 active:bg-destructive/20"
        @click="loadAll"
      >
        Повторить
      </Button>
    </div>

    <template v-else-if="workload">
      <!-- Уведомления о действиях без window.alert -->
      <div
        v-if="actionError"
        role="alert"
        class="flex items-center justify-between gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
      >
        <span>{{ actionError }}</span>
        <Button
          type="button"
          variant="link"
          size="xs"
          class="h-auto min-h-6 min-w-6 border-0 px-1 py-0 text-xs font-normal text-destructive underline"
          @click="actionError = ''"
        >Скрыть</Button>
      </div>
      <div
        v-if="actionMessage"
        role="status"
        data-test="reassign-success-banner"
        class="flex items-center justify-between gap-2 rounded-md border border-border bg-status-success-bg px-3 py-2 text-xs text-status-success-fg"
      >
        <span>{{ actionMessage }}</span>
        <Button
          type="button"
          variant="link"
          size="xs"
          class="h-auto min-h-6 min-w-6 border-0 px-1 py-0 text-xs font-normal text-status-success-fg underline"
          @click="actionMessage = ''"
        >Скрыть</Button>
      </div>

      <!-- Переключатель «Люди» / «ИИ-агенты» и раздельная сводка -->
      <div class="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border p-3">
        <div class="inline-flex rounded-md border border-border bg-muted/40 p-0.5" role="tablist" aria-label="Категория исполнителей">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            role="tab"
            :aria-selected="activeActorKind === 'human'"
            data-test="actor-toggle-humans"
            class="h-auto gap-1.5 rounded border-0 px-3 py-1.5 text-xs font-medium motion-safe:active:translate-y-0 [&_svg:not(.v5b-glass-icon)]:size-3.5"
            :class="activeActorKind === 'human' ? 'bg-background text-foreground shadow-sm hover:bg-background active:bg-background' : 'text-muted-foreground hover:bg-transparent hover:text-foreground active:bg-transparent'"
            @click="activeActorKind = 'human'"
          >
            <Users class="size-3.5" />
            Люди ({{ workload.summary.humanCount }})
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            role="tab"
            :aria-selected="activeActorKind === 'agent'"
            data-test="actor-toggle-agents"
            class="h-auto gap-1.5 rounded border-0 px-3 py-1.5 text-xs font-medium motion-safe:active:translate-y-0 [&_svg:not(.v5b-glass-icon)]:size-3.5"
            :class="activeActorKind === 'agent' ? 'bg-background text-foreground shadow-sm hover:bg-background active:bg-background' : 'text-muted-foreground hover:bg-transparent hover:text-foreground active:bg-transparent'"
            @click="activeActorKind = 'agent'"
          >
            <Bot class="size-3.5" />
            ИИ-агенты ({{ workload.summary.agentCount }})
          </Button>
        </div>

        <div v-if="activeActorKind === 'human'" class="flex flex-wrap items-center gap-4 text-xs text-muted-foreground" data-test="humans-summary">
          <span>Открыто на людях: <b class="text-foreground tabular-nums">{{ workload.summary.humanOpenTasks }}</b></span>
          <span>Скорость команды (12 нед.): <b class="text-foreground tabular-nums">{{ workload.summary.humanWeeklyThroughput }} зад./нед.</b></span>
          <span :class="workload.summary.overloadedHumanCount > 0 ? 'font-medium text-destructive' : ''">
            Перегружено: <b class="tabular-nums">{{ workload.summary.overloadedHumanCount }}</b>
          </span>
        </div>
        <div v-else class="flex flex-wrap items-center gap-4 text-xs text-muted-foreground" data-test="agents-summary">
          <span>Открыто на агентах: <b class="text-foreground tabular-nums">{{ workload.summary.agentOpenTasks }}</b></span>
          <span>Скорость агентов (12 нед.): <b class="text-foreground tabular-nums">{{ workload.summary.agentWeeklyThroughput }} зад./нед.</b></span>
        </div>
        <DevExportMenu
          endpoint="/api/dev/export/tasks"
          :cards="exportCards"
          :disabled="loading || !!incompleteActor"
          label="Выгрузить задачи"
          fallback-name="Загрузка"
        />
        <p v-if="incompleteActor && !loading" role="status" data-test="workload-export-warning" class="w-full text-xs text-muted-foreground">
          Выгрузка недоступна. У исполнителя «{{ incompleteActor.name }}» показано
          {{ incompleteActor.openTasks.length }} из {{ incompleteActor.openCount }} открытых задач.
        </p>
      </div>

      <!-- Таблица исполнителей выбранной категории -->
      <section class="rounded-lg border border-border">
        <div v-if="visibleActors.length === 0" class="p-6 text-center text-sm text-muted-foreground">
          {{ activeActorKind === 'agent' ? 'Активных ИИ-агентов в аккаунте нет' : 'Активных сотрудников не найдено' }}
        </div>

        <ul v-else class="divide-y divide-border" data-test="actors-list">
          <li
            v-for="person in visibleActors"
            :key="person.userId"
            :data-test="`workload-row-${person.userId}`"
            class="p-3 transition-colors"
            :class="person.overloaded ? 'bg-destructive/5' : ''"
          >
            <div class="flex flex-wrap items-center gap-3">
              <!-- Кнопка раскрытия задач + имя + статусные метки -->
              <div class="flex min-w-56 flex-1 items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="icon-xs"
                  :data-test="`toggle-tasks-${person.userId}`"
                  :aria-expanded="expandedUsers.has(person.userId)"
                  :disabled="person.openTasks.length === 0"
                  class="size-6 shrink-0 rounded border-border bg-transparent text-muted-foreground shadow-none hover:bg-transparent active:bg-transparent enabled:hover:bg-muted enabled:active:bg-surface-selected disabled:pointer-events-auto disabled:cursor-default disabled:bg-transparent disabled:opacity-40 motion-safe:active:translate-y-0 [&_svg:not(.v5b-glass-icon)]:size-3.5"
                  :title="person.openTasks.length ? 'Показать открытые задачи и переназначить' : 'Открытых задач нет'"
                  @click="toggleExpanded(person)"
                >
                  <ChevronDown v-if="expandedUsers.has(person.userId)" class="size-3.5" />
                  <ChevronRight v-else class="size-3.5" />
                </Button>

                <div class="min-w-0">
                  <div class="flex flex-wrap items-center gap-1.5">
                    <span class="truncate text-sm font-medium text-foreground">{{ person.name }}</span>
                    <span
                      v-if="person.overloaded"
                      data-test="overload-badge"
                      class="inline-flex items-center gap-1 rounded bg-destructive/15 px-1.5 py-0.5 text-xs font-semibold text-destructive"
                      title="Нагрузка превышает недельную ёмкость (предупреждение, не блокирует назначение)"
                    >
                      <AlertTriangle class="size-3" /> Перегруз
                    </span>
                    <span
                      v-if="person.capacity.onVacation || person.capacity.vacationDaysInWeek > 0"
                      data-test="vacation-badge"
                      class="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground"
                      :title="`Отпуск: ${person.capacity.vacationFrom ?? ''} — ${person.capacity.vacationTo ?? ''}`"
                    >
                      <CalendarDays class="size-3" />
                      {{ person.capacity.onVacation ? 'В отпуске' : `Отпуск (${person.capacity.vacationDaysInWeek} дн.)` }}
                    </span>
                    <span
                      v-if="person.capacity.dutyHoursPerWeek > 0"
                      data-test="duty-badge"
                      class="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground"
                    >
                      Дежурство {{ person.capacity.dutyHoursPerWeek }} ч/нед.
                    </span>
                  </div>
                  <div class="text-xs text-muted-foreground">@{{ person.login }}</div>
                </div>
              </div>

              <!-- Метрики: Открыто / В работе / Закрывает в нед. / Ёмкость -->
              <div class="grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
                <div>
                  <div class="text-xs text-muted-foreground">Открыто</div>
                  <div class="font-semibold tabular-nums">{{ person.openCount }}</div>
                </div>
                <div>
                  <div class="text-xs text-muted-foreground">В работе</div>
                  <div class="font-semibold tabular-nums">{{ person.inProgressCount }}</div>
                </div>
                <div :title="`Закрыто за 12 недель: ${person.closedLast12Weeks}`">
                  <div class="text-xs text-muted-foreground">Закрывает в нед.</div>
                  <div class="font-semibold tabular-nums">{{ person.weeklyThroughput }}</div>
                </div>
                <div>
                  <div class="text-xs text-muted-foreground">Ёмкость</div>
                  <div class="flex items-center gap-1.5">
                    <span class="font-semibold tabular-nums">{{ capacityLabel(person.capacity) }}</span>
                    <Button
                      v-if="person.canEditCapacity"
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      :data-test="`edit-capacity-${person.userId}`"
                      class="size-6 min-h-6 min-w-6 rounded text-muted-foreground hover:bg-muted hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5"
                      title="Настроить недельную ёмкость, отпуск и дежурства"
                      aria-label="Настроить недельную ёмкость, отпуск и дежурства"
                      @click="openCapacityModal(person)"
                    >
                      <SlidersHorizontal class="size-3.5" />
                    </Button>
                  </div>
                </div>
              </div>

              <!-- Полоса нагрузки с красной отметкой 100% -->
              <div class="w-full sm:w-44" :data-test="`load-bar-${person.userId}`">
                <div class="mb-1 flex items-center justify-between text-xs">
                  <span class="text-muted-foreground">Нагрузка</span>
                  <span
                    class="tabular-nums"
                    :title="`Открытых задач: ${person.openCount}, ёмкость: ${capacityLabel(person.capacity)}`"
                    :class="person.overloaded ? 'font-bold text-destructive' : 'font-medium text-foreground'"
                  >
                    {{ hasCapacity(person.capacity) || !person.openCount ? weekLoadText(person.loadPct) : 'нет времени' }}
                  </span>
                </div>
                <div class="relative h-2.5 w-full overflow-hidden rounded-full bg-muted">
                  <span
                    class="block h-full rounded-full transition-all"
                    :class="person.overloaded ? 'bg-destructive' : 'bg-primary'"
                    :style="{ width: `${loadBarFillPct(person.loadPct)}%` }"
                  />
                  <!-- Линия 100% недельной ёмкости (на шкале 0..150% это 66.67%) -->
                  <span
                    class="pointer-events-none absolute inset-y-0 w-0.5 bg-destructive/80"
                    style="left: 66.67%"
                    title="Граница 100% недельной ёмкости"
                  />
                </div>
              </div>

              <!-- Прогноз Монте-Карло: Закончит всё (50% / 85%) -->
              <div class="w-full sm:w-56">
                <div class="text-xs text-muted-foreground">Закончит всё (50% / 85%)</div>
                <div
                  v-if="!person.hasEnoughHistory"
                  data-test="insufficient-history-badge"
                  class="mt-0.5 inline-flex items-center rounded bg-muted px-2 py-0.5 text-xs text-muted-foreground"
                >
                  Недостаточно истории (&lt; 6 нед.)
                </div>
                <div
                  v-else-if="person.p50Date && person.p85Date"
                  data-test="person-forecast-dates"
                  class="mt-0.5 text-xs font-medium tabular-nums text-foreground"
                >
                  50%: {{ dayWithYear(person.p50Date) }} · 85%: {{ dayWithYear(person.p85Date) }}
                </div>
                <div v-else class="mt-0.5 text-xs text-muted-foreground">
                  Нет закрытых за 12 нед.
                </div>
              </div>
            </div>

            <!-- Раскрывающийся список задач человека с переназначением в 1 клик -->
            <div
              v-if="expandedUsers.has(person.userId) && person.openTasks.length > 0"
              class="mt-3 rounded-md border border-border bg-background p-2"
              :data-test="`expanded-tasks-${person.userId}`"
            >
              <div class="mb-1.5 px-1 text-xs font-medium text-muted-foreground">
                Открытые задачи ({{ person.openTasks.length }}) — переназначение без ухода с экрана:
              </div>
              <ul class="divide-y divide-border/70">
                <li
                  v-for="task in person.openTasks"
                  :key="task.id"
                  :data-test="`open-task-${task.id}`"
                  class="flex flex-wrap items-center gap-2 px-1 py-1.5 text-xs"
                >
                  <Button
                    type="button"
                    variant="link"
                    size="xs"
                    class="flex h-auto min-h-6 min-w-0 flex-1 justify-start gap-2 border-0 p-0 text-left text-xs font-normal text-foreground"
                    @click="emit('open-record', task.id)"
                  >
                    <span class="shrink-0 font-mono text-xs text-muted-foreground">#{{ task.seq ?? task.id }}</span>
                    <span class="truncate font-medium text-foreground">{{ task.title }}</span>
                  </Button>
                  <span class="shrink-0 rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                    {{ task.statusName }}
                  </span>

                  <div v-if="humanTeammates.length > 1" class="flex items-center gap-1.5">
                    <label :for="`reassign-${person.userId}-${task.id}`" class="sr-only">Переназначить на сотрудника</label>
                    <DevSelect
                      :id="`reassign-${person.userId}-${task.id}`"
                      :model-value="reassignTargets[task.id] || null"
                      :options="reassignOptionsFor(person.userId)"
                      :data-test="`reassign-select-${task.id}`"
                      aria-label="Переназначить на сотрудника"
                      placeholder="Выбрать сотрудника…"
                      class="h-7 w-auto min-w-40 max-w-60 border-control bg-background px-2 text-xs text-foreground shadow-none"
                      @update:model-value="(val) => { reassignTargets[task.id] = val ?? 0; }"
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      class="h-7 px-2 text-xs [&_svg:not(.v5b-glass-icon)]:size-3"
                      :data-test="`reassign-btn-${task.id}`"
                      :disabled="!reassignTargets[task.id] || reassigningRecordId === task.id"
                      @click="handleReassign(task.id, person.userId)"
                    >
                      <ArrowRightLeft class="size-3" />
                      {{ reassigningRecordId === task.id ? 'Перенос…' : 'Переназначить' }}
                    </Button>
                  </div>
                </li>
              </ul>
            </div>
          </li>
        </ul>
      </section>

      <!-- Две аналитические панели: «Прогноз релиза» и «Что если добавить +N задач» -->
      <div class="grid gap-4 lg:grid-cols-2">
        <!-- Блок «Прогноз релиза» -->
        <section class="rounded-lg border border-border p-3.5" data-test="release-forecast-block">
          <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h3 class="flex items-center gap-1.5 text-sm font-semibold text-foreground">
              <Flag class="size-4 text-primary" /> Прогноз релиза (Монте-Карло)
            </h3>
            <div class="flex items-center gap-1.5">
              <label for="release-forecast-board" class="sr-only">Релиз или доска</label>
              <DevSelect
                id="release-forecast-board"
                v-model="selectedReleaseBoardId"
                :options="releaseForecastOptions"
                :disabled="loading || releaseForecastOptions.length === 0"
                placeholder="Нет открытых досок"
                aria-label="Релиз или доска"
                data-test="release-forecast-select"
                class="h-8 w-auto min-w-44 max-w-64 border-control bg-background px-2.5 text-xs shadow-none"
                @change="reloadReleaseForecast"
              />
            </div>
            <DevExportMenu
              v-if="selectedReleaseBoardId"
              :endpoint="`/api/dev/export/board/${selectedReleaseBoardId}`"
              :disabled="loading || forecastLoading || Number(selectedReleaseBoardId) !== releaseForecast?.boardId"
              label="Выгрузить доску"
              fallback-name="Доска прогноза"
            />
          </div>

          <template v-if="releaseForecast">
            <div class="mb-3 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
              <span>Осталось задач: <b class="text-foreground tabular-nums">{{ releaseForecast.remainingTasks }}</b></span>
              <span>Скорость людей: <b class="text-foreground tabular-nums">{{ releaseForecast.teamWeeklyThroughput }} зад./нед.</b></span>
              <span v-if="releaseForecast.targetDate">
                Срок доски: <b class="text-foreground">{{ dayWithYear(releaseForecast.targetDate) }}</b>
              </span>
            </div>

            <div
              v-if="!releaseForecast.hasEnoughHistory"
              data-test="release-insufficient-history"
              class="rounded-md border border-dashed border-border bg-muted/40 p-3 text-xs text-muted-foreground"
            >
              Недостаточно истории (&lt; 6 нед.) — прогноз сроков релиза и гистограмма появятся после накопления 6 недель закрытых задач.
            </div>

            <template v-else>
              <div class="mb-3 flex flex-wrap items-center gap-2">
                <span v-if="releaseForecast.p50Date" class="rounded-md bg-muted px-2.5 py-1 text-xs">
                  P50: <b class="tabular-nums">{{ dayWithYear(releaseForecast.p50Date) }}</b>
                </span>
                <span v-if="releaseForecast.p85Date" class="rounded-md bg-muted px-2.5 py-1 text-xs">
                  P85: <b class="tabular-nums">{{ dayWithYear(releaseForecast.p85Date) }}</b>
                </span>
                <span
                  v-if="releaseForecast.chanceByTargetPct != null"
                  data-test="release-chance-pct"
                  class="inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-semibold"
                  :class="chanceBadgeClass(releaseForecast.chanceByTargetPct)"
                >
                  <CheckCircle2 class="size-3.5" />
                  Шанс успеть к сроку: {{ releaseForecast.chanceByTargetPct }}%
                </span>
              </div>

              <div v-if="releaseForecast.histogram.length > 0" class="space-y-1.5" data-test="release-histogram">
                <div class="text-xs font-medium text-muted-foreground">
                  Гистограмма вероятности завершения по неделям:
                </div>
                <div
                  v-for="bucket in releaseForecast.histogram"
                  :key="bucket.weekOffset"
                  class="flex items-center gap-2 text-xs"
                >
                  <span class="w-28 shrink-0 text-xs tabular-nums text-muted-foreground">
                    {{ bucket.weekOffset === 0 ? 'Готово' : `+${bucket.weekOffset} нед. (${dayWithYear(bucket.weekEndingDate)})` }}
                  </span>
                  <div class="h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-muted">
                    <span
                      class="block h-full rounded-full bg-primary"
                      :style="{ width: `${Math.max(3, Math.min(100, bucket.probabilityPct))}%` }"
                    />
                  </div>
                  <span class="w-24 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
                    {{ bucket.probabilityPct }}% (Σ {{ bucket.cumulativePct }}%)
                  </span>
                </div>
              </div>
              <p v-else class="text-xs text-muted-foreground">
                За последние 12 недель нет закрытых задач для построения гистограммы.
              </p>
            </template>
          </template>
        </section>

        <DevWhatIf :project-id="projectId" :slice="slice" :discipline="discipline" :version="loads" />
      </div>
    </template>

    <DevCapacityModal
      :person="editingPerson"
      @close="editingPerson = null"
      @saved="onCapacitySaved"
    />
  </div>
</template>
