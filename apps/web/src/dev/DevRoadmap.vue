<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import { api, type AssigneeWorkloadForecast, type RoadmapData, type RoadmapProject } from '../api';
import { confirmAction } from '@/lib/action-help';
import DevGoalEditor from './DevGoalEditor.vue';
import DevReleaseShares from './DevReleaseShares.vue';
import DevSelect from './DevSelect.vue';
import PersonAvatar from './PersonAvatar.vue';
import { ddmm } from './backlog-rows';
import { dayWithYear, localDateInput } from './dev-dates';
import { PHONE_ROW } from './phone-row';
import { doneText, RELEASE_SCOPE_NOTE, releasesOfProject, releaseTitle, showsShares } from './product-release';
import { healthLabel, healthOption } from './project-health';
import { goalStates, localDayNumber, projectBar, releaseBar, shiftedDates, timeline, type Scale } from './roadmap';
import { t } from '@/i18n';

/** Проекты выбранного продукта; null или нет — все проекты. */
const props = defineProps<{ projectIds?: ReadonlySet<number> | null }>();
const emit = defineEmits<{ 'open-record': [id: number]; 'open-board': [id: number] }>();
const data = ref<RoadmapData>();
const loading = ref(false);
const saving = ref(false);
const error = ref('');
const scale = ref<Scale>('months');
const now = ref(new Date());
const anchor = ref(new Date(now.value));
const axis = computed(() => timeline(anchor.value, scale.value));
const today = computed(() => axis.value.x(now.value.toISOString()));
const todayLabel = computed(() => t('Сегодня {v0}', { v0: ddmm(now.value.toISOString()) }));
const timelineViewport = ref<HTMLElement | null>(null);
const projectHeader = ref<HTMLElement | null>(null);
const todayMarker = ref<HTMLElement | null>(null);
const selectedId = ref<number>();
const filter = ref('all');
const editing = ref(false);
const undatedOpen = ref(false);
const team = ref<AssigneeWorkloadForecast[]>([]);
const teamLoading = ref(false);
const teamError = ref('');
const dueInput = ref('');

const goal = computed(() => data.value?.goals.find((g) => String(g.id) === filter.value));
const filterOptions = computed(() => [
  { value: 'all', label: t('Все проекты') },
  { value: 'none', label: t('Без цели') },
  ...(data.value?.goals ?? []).map((g) => ({ value: String(g.id), label: `${g.quarter} · ${g.title}` })),
]);
const groups = computed(() => {
  if (!data.value) return [];
  const allLinked = new Set(data.value.goals.flatMap((g) => g.projectIds));
  const links = new Set(goal.value?.projectIds);
  return data.value.projects.filter((p) => {
    if (props.projectIds && !props.projectIds.has(p.id)) return false;
    if (filter.value === 'all') return true;
    return filter.value === 'none' ? !allLinked.has(p.id) : links.has(p.id);
  });
});
/** Релизы продукта — строками под ним; у проекта в составе они видны в боковой панели (GitLab #386). */
const openReleases = computed(() => (data.value?.releases ?? []).filter((r) => !r.closedAt));
const releasesUnder = (id: number) => openReleases.value.filter((r) => r.productId === id);
const milestones = computed(() => {
  const map = new Map<number, RoadmapData['milestones']>();
  for (const m of data.value?.milestones ?? []) {
    const list = map.get(m.projectId) ?? [];
    list.push(m);
    map.set(m.projectId, list);
  }
  return map;
});
/** Проект со сроками, релизами или вехами стоит на шкале; остальные сворачиваются в одну строку (GitLab #424). */
const hasSchedule = (p: RoadmapProject): boolean => Boolean(
  p.dueAt || p.startAt || releasesUnder(p.id).length > 0 || (milestones.value.get(p.id)?.length ?? 0) > 0,
);
const singleProject = computed(() => props.projectIds != null && props.projectIds.size === 1);
const scheduledGroups = computed(() => (singleProject.value ? groups.value : groups.value.filter(hasSchedule)));
const undatedGroups = computed(() => (singleProject.value ? [] : groups.value.filter((p) => !hasSchedule(p))));
const selected = computed(() =>
  groups.value.find((p) => p.id === selectedId.value) ?? scheduledGroups.value[0] ?? groups.value[0],
);
const selectedMilestones = computed(() => data.value?.milestones.filter((m) => m.projectId === selected.value?.id) ?? []);
const selectedReleases = computed(() => (selected.value ? releasesOfProject(openReleases.value, selected.value.id) : []));
const dependencies = computed(() => {
  if (!data.value || !selected.value) return [];
  const titles = new Map([...data.value.projects, ...data.value.milestones].map((r) => [r.id, r.title]));
  const ids = new Set([selected.value.id, ...selectedMilestones.value.map((m) => m.id)]);
  return data.value.links.filter((l) => ids.has(l.before) || ids.has(l.after))
    .map((l) => ({ ...l, source: titles.get(l.before), target: titles.get(l.after) }));
});

async function load() {
  loading.value = true;
  error.value = '';
  now.value = new Date();
  try {
    data.value = await api.devRoadmap.list();
    if (editing.value && !(filter.value === 'all' ? data.value.canCreateGoal : goal.value?.canEdit)) {
      editing.value = false;
    }
    if (filter.value !== 'none' && !goal.value) filter.value = 'all';
  } catch (e) {
    error.value = e instanceof Error ? e.message : t('Не удалось загрузить роадмап.');
  } finally {
    loading.value = false;
  }
}
onMounted(load);

watch(selected, async (p, _previous, onCleanup) => {
  dueInput.value = localDateInput(p?.dueAt);
  team.value = [];
  teamError.value = '';
  teamLoading.value = !!p;
  if (!p) return;
  let active = true;
  onCleanup(() => { active = false; });
  try {
    const workload = await api.devForecast.workload({ projectId: p.id });
    if (active) team.value = workload.humans.filter((u) => u.openCount > 0);
  } catch (e) {
    if (active) teamError.value = e instanceof Error ? e.message : t('Не удалось загрузить ёмкость команды.');
  } finally {
    if (active) teamLoading.value = false;
  }
});

function page(direction: number) {
  anchor.value = new Date(anchor.value.getFullYear(), anchor.value.getMonth() + axis.value.step * direction, 1);
}
async function showToday() {
  now.value = new Date();
  anchor.value = new Date(now.value);
  await nextTick();
  const viewport = timelineViewport.value;
  const header = projectHeader.value;
  const marker = todayMarker.value;
  if (!viewport || !header || !marker || viewport.scrollWidth <= viewport.clientWidth) return;

  // Левую часть шкалы перекрывает закреплённый столбец. Прокручиваем только саму шкалу.
  const labels = header.getBoundingClientRect();
  const center = labels.right + (viewport.clientWidth - labels.width) / 2;
  const target = viewport.scrollLeft + marker.getBoundingClientRect().left - center;
  viewport.scrollLeft = Math.max(0, Math.min(target, viewport.scrollWidth - viewport.clientWidth));
}
function focusDay(day: string) {
  anchor.value = new Date(day);
}
function focusGoal() {
  editing.value = false;
  if (!goal.value) return;
  const [year, part] = goal.value.quarter.split('-Q');
  anchor.value = new Date(Number(year), (Number(part) - 1) * 3, 1);
}
async function savedGoal(id: number) {
  editing.value = false;
  filter.value = String(id);
  await load();
  focusGoal();
}
const drag = ref<{ id: number; pointer: number; origin: number; width: number; delta: number }>();
function beginDrag(e: PointerEvent, project: RoadmapProject) {
  selectedId.value = project.id;
  if (!project.canEdit || saving.value || e.button !== 0 || !project.dueAt) return;
  const button = e.currentTarget as HTMLButtonElement;
  const width = button.parentElement?.getBoundingClientRect().width;
  if (!width) return;
  button.setPointerCapture(e.pointerId);
  drag.value = { id: project.id, pointer: e.pointerId, origin: e.clientX, width, delta: 0 };
}
function moveDrag(e: PointerEvent) {
  const d = drag.value;
  if (d && d.pointer === e.pointerId) d.delta = Math.round((e.clientX - d.origin) * axis.value.days / d.width);
}
function endDrag(e: PointerEvent, p: RoadmapProject) {
  const d = drag.value;
  if (!d || d.pointer !== e.pointerId || p.id !== d.id) return;
  drag.value = undefined;
  if (d.delta) void shiftProject(p, d.delta);
}
function barStyle(p: RoadmapProject) {
  const days = drag.value?.id === p.id ? drag.value.delta : 0;
  return { ...projectBar(p, axis.value), transform: `translateX(${(days / axis.value.days) * (drag.value?.width ?? 0)}px)` };
}
async function shiftProject(p: RoadmapProject, days: number) {
  if (!p.canEdit || saving.value) return;
  const patch = shiftedDates(p, days);
  if (!patch) return;
  saving.value = true;
  error.value = '';
  try {
    const confirmed = await confirmAction(t('Перенести срок проекта «{v0}»?', { v0: p.title }), {
      effect: t('Срок изменится с {v0} на {v1}. ', { v0: dayWithYear(p.dueAt), v1: dayWithYear(patch.dueAt) })
        + (patch.startAt ? t('Начало переместится на {v0}.', { v0: dayWithYear(patch.startAt) }) : ''),
      scope: t('Изменятся даты этого проекта. Сроки его задач и вех сохранятся.'),
      undo: t('Перенесите полосу обратно или укажите прежнюю дату.'),
    }, { confirmLabel: t('Перенести') });
    if (!confirmed) return;
    await api.updateRecord(p.id, patch);
    focusDay(patch.dueAt);
    await load();
  } catch (e) {
    error.value = e instanceof Error ? e.message : t('Не удалось изменить срок. Обновите роадмап.');
  } finally {
    if (selected.value?.id === p.id) dueInput.value = localDateInput(selected.value.dueAt);
    saving.value = false;
  }
}
function applyDate() {
  const p = selected.value;
  if (p?.dueAt && dueInput.value) void shiftProject(p, localDayNumber(dueInput.value) - localDayNumber(p.dueAt));
}
</script>

<template>
  <section class="min-h-0 flex-1 space-y-3 overflow-auto pb-5 text-sm" :aria-label="t('Роадмап')">
    <div class="flex flex-wrap items-center gap-2">
      <DevSelect
        v-model="filter"
        :options="filterOptions"
        :aria-label="t('Квартальная цель')"
        data-test="roadmap-goal-filter"
        class="w-auto max-w-72 text-sm"
        @change="focusGoal"
      />
      <Button v-if="data?.canCreateGoal && !editing" type="button" variant="outline" size="sm" @click="filter = 'all'; editing = true">{{ t('+ Цель') }}</Button>
      <div class="ml-auto flex flex-wrap items-center gap-1.5 max-md:ml-0 max-md:w-full" :class="PHONE_ROW">
        <ButtonGroup :aria-label="t('Масштаб шкалы')">
          <Button type="button" variant="outline" size="sm" :selected="scale === 'months'" :aria-pressed="scale === 'months'" @click="scale = 'months'">{{ t('Месяцы') }}</Button>
          <Button type="button" variant="outline" size="sm" :selected="scale === 'quarters'" :aria-pressed="scale === 'quarters'" @click="scale = 'quarters'">{{ t('Кварталы') }}</Button>
        </ButtonGroup>
        <ButtonGroup :aria-label="t('Навигация по периодам')">
          <Button type="button" variant="outline" size="icon-sm" :aria-label="t('Предыдущий период')" @click="page(-1)">←</Button>
          <Button type="button" variant="outline" size="sm" @click="showToday">{{ t('Сегодня') }}</Button>
          <Button type="button" variant="outline" size="icon-sm" :aria-label="t('Следующий период')" @click="page(1)">→</Button>
        </ButtonGroup>
        <Button type="button" variant="outline" size="sm" :disabled="loading || saving" @click="load">{{ t('Обновить') }}</Button>
      </div>
    </div>

    <DevGoalEditor v-if="editing && data" :key="goal ? goal.id + '-' + goal.revision : 'new'" :goal="goal" :projects="data.projects" @saved="savedGoal" @cancel="editing = false" />
    <div v-else-if="goal" class="flex flex-wrap items-center gap-3 rounded-lg border border-border p-3">
      <strong>{{ goal.title }}</strong>
      <span class="inline-flex items-center gap-1.5">{{ goal.quarter }} · <PersonAvatar :name="goal.owner" class="size-5 shrink-0 text-[10px]" aria-hidden="true" /> {{ goal.owner }}</span>
      <span>{{ t(goalStates[goal.state]) }}</span>
      <span class="rounded-full border px-2 py-0.5 text-xs" :class="healthOption(goal.health)?.pillClass">{{ goal.health ? healthLabel(goal.health) : t('Нет оценки') }}</span>
      <span>{{ goal.percent == null ? '—' : goal.percent + '%' }} {{ t('по доступным проектам') }}</span>
      <Button v-if="goal.canEdit" type="button" variant="outline" size="sm" class="ml-auto" @click="editing = true">{{ t('Изменить цель') }}</Button>
    </div>
    <p v-if="error" role="alert" class="text-destructive">{{ error }}</p>
    <p v-if="loading && !data" role="status">{{ t('Загружаем роадмап…') }}</p>
    <p v-else-if="data && !groups.length" class="py-8 text-center text-muted-foreground">{{ t('Нет доступных проектов в этой группе.') }}</p>
    <div v-else-if="data && selected" class="grid min-w-0 items-start gap-3 xl:grid-cols-[minmax(0,1fr)_19rem]">
      <div class="min-w-0 space-y-2">
        <div ref="timelineViewport" class="overflow-auto rounded-lg border border-border" data-test="timeline">
          <div class="min-w-[48rem]">
            <div class="grid grid-cols-[12rem_1fr] border-b border-border bg-muted/40">
              <strong ref="projectHeader" class="sticky left-0 z-20 bg-background px-3 py-2">{{ t('Проекты и вехи') }}</strong>
              <div class="relative">
                <span v-for="t in axis.ticks" :key="t.label" class="absolute inset-y-0 border-l border-border py-2 text-center text-xs text-muted-foreground" :style="{ left: t.x + '%', width: t.width + '%' }">{{ t.label }}</span>
              </div>
            </div>
            <div class="relative">
              <div class="pointer-events-none absolute inset-y-0 left-48 right-0">
                <div v-for="t in axis.ticks" :key="t.label" class="absolute inset-y-0 border-l border-border" :style="{ left: t.x + '%' }" />
                <div v-if="today >= 0 && today < 100" ref="todayMarker" class="absolute inset-y-0 z-10 border-l-2 border-primary" :style="{ left: today + '%' }" data-test="today">
                  <span class="absolute right-0 top-0 whitespace-nowrap rounded-l bg-primary px-1.5 text-xs text-primary-foreground">{{ todayLabel }}</span>
                </div>
              </div>
              <div v-for="p in scheduledGroups" :key="p.id" class="border-b border-border last:border-b-0" :class="selected.id === p.id ? 'bg-primary/5' : ''">
                <div class="grid grid-cols-[12rem_1fr]">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    class="sticky left-0 z-10 block h-auto w-full truncate rounded-none border-0 bg-background px-3 py-2 text-left text-sm font-medium text-foreground hover:bg-background hover:underline active:bg-background focus-visible:focus-ring-inset motion-safe:active:translate-y-0 enabled:aria-[pressed=true]:border-transparent enabled:aria-[pressed=true]:bg-background enabled:aria-[pressed=true]:text-foreground"
                    :aria-pressed="selected.id === p.id"
                    :title="p.title"
                    @click="selectedId = p.id"
                  >
                    {{ p.title }}
                    <span class="block text-xs font-normal text-muted-foreground">{{ healthLabel(p.health) }}</span>
                  </Button>
                  <div class="relative min-h-12 overflow-hidden">
                    <Button
                      v-if="projectBar(p, axis)"
                      type="button"
                      variant="outline"
                      size="xs"
                      class="absolute top-3 h-6 min-w-2 touch-none select-none gap-0 rounded-md px-1 text-xs font-normal shadow-none hover:border-current/50 hover:bg-current/15 active:bg-current/20 motion-safe:active:translate-y-0"
                      :class="[healthOption(p.health)?.pillClass ?? 'border-border bg-muted text-foreground', p.canEdit ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer']"
                      :style="barStyle(p)"
                      :data-test="'bar-' + p.id"
                      :aria-label="p.title + t(', срок ') + dayWithYear(p.dueAt)"
                      :title="p.title + ' · ' + dayWithYear(p.dueAt) + (p.canEdit ? t(' · Перетащите для переноса срока') : '')"
                      @click="selectedId = p.id" @pointerdown="beginDrag($event, p)" @pointermove="moveDrag"
                      @pointerup="endDrag($event, p)" @pointercancel="drag = undefined" @lostpointercapture="drag = undefined"
                    >
                      <span class="block truncate">{{ dayWithYear(p.dueAt) }}</span>
                    </Button>
                    <Button
                      v-else-if="p.dueAt"
                      type="button"
                      variant="link"
                      size="xs"
                      class="absolute left-3 top-4 h-auto border-0 p-0 text-xs font-normal text-muted-foreground hover:text-foreground"
                      @click="focusDay(p.dueAt); selectedId = p.id"
                    > {{ t('К сроку ·') }} {{ dayWithYear(p.dueAt) }}
                    </Button>
                    <span v-else class="absolute left-3 top-4 text-xs text-muted-foreground">{{ t('Без срока') }}</span>
                  </div>
                </div>
                <div v-for="r in releasesUnder(p.id)" :key="`release-${r.id}`" class="grid grid-cols-[12rem_1fr] text-xs" :data-test="`roadmap-release-${r.id}`">
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    class="sticky left-0 z-10 block h-auto w-full truncate rounded-none border-0 bg-background py-1.5 pl-6 pr-2 text-left text-xs font-medium text-foreground hover:bg-background hover:underline active:bg-background focus-visible:focus-ring-inset motion-safe:active:translate-y-0"
                    :title="t('Релиз {v0}', { v0: releaseTitle(r) })"
                    @click="emit('open-board', r.boardId)"
                  >{{ t('Релиз') }} {{ releaseTitle(r) }}</Button>
                  <div class="relative min-h-8 overflow-hidden">
                    <Button
                      v-if="releaseBar(r, axis)"
                      type="button"
                      variant="outline"
                      size="xs"
                      class="absolute top-1 block h-6 min-w-[5.5rem] max-w-full overflow-hidden rounded-md border-primary/35 bg-primary/10 p-0 text-left text-xs shadow-none transition-colors hover:border-primary/60 hover:bg-primary/15 active:bg-primary/20 motion-safe:active:translate-y-0"
                      :style="releaseBar(r, axis)!.style"
                      :data-test="`roadmap-release-bar-${r.id}`"
                      :aria-label="t('Релиз {v0}, {v1}', { v0: releaseTitle(r), v1: doneText(r) })"
                      :title="`${releaseTitle(r)} · ${dayWithYear(r.endsOn)} · ${doneText(r)}, ${t(RELEASE_SCOPE_NOTE)}`"
                      @click="emit('open-board', r.boardId)"
                    >
                      <span class="pointer-events-none absolute inset-y-0 left-0 bg-primary/25" :style="{ width: `${releaseBar(r, axis)!.percent}%` }" aria-hidden="true" />
                      <span class="relative z-10 flex h-full items-center justify-between gap-1.5 whitespace-nowrap px-2 font-medium text-foreground">
                        <span class="truncate">{{ r.version ?? r.name }}</span>
                        <span class="shrink-0 tabular-nums">{{ r.percent }}%</span>
                      </span>
                    </Button>
                    <Button
                      v-else
                      type="button"
                      variant="link"
                      size="xs"
                      class="absolute left-3 top-1.5 h-auto border-0 p-0 text-xs font-normal text-muted-foreground hover:text-foreground"
                      @click="r.endsOn ? focusDay(r.endsOn) : emit('open-board', r.boardId)"
                    >
                      {{ r.endsOn ? dayWithYear(r.endsOn) : t('Без срока') }} · {{ r.percent }}%
                    </Button>
                  </div>
                </div>
                <div v-for="m in milestones.get(p.id)" :key="m.id" class="grid grid-cols-[12rem_1fr] text-xs">
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    class="sticky left-0 z-10 block h-auto w-full truncate rounded-none border-0 bg-background py-1.5 pl-6 pr-2 text-left text-xs font-normal text-muted-foreground hover:bg-background hover:text-foreground hover:underline active:bg-background focus-visible:focus-ring-inset motion-safe:active:translate-y-0"
                    :title="m.title"
                    @click="emit('open-record', m.id)"
                  >{{ m.title }}</Button>
                  <div class="relative min-h-7">
                    <Button
                      v-if="m.dueAt && axis.x(m.dueAt) >= 0 && axis.x(m.dueAt) < 100"
                      type="button"
                      variant="ghost"
                      size="xs"
                      class="absolute top-1 h-auto gap-1 rounded border-0 px-0.5 py-0 text-xs font-medium text-foreground motion-safe:active:translate-y-0"
                      :style="{ left: axis.x(m.dueAt) + '%', transform: axis.x(m.dueAt) > 85 ? 'translateX(-100%)' : 'translateX(-5px)' }"
                      :aria-label="m.title + ', ' + m.percent + '%'"
                      :title="m.title + ' · ' + dayWithYear(m.dueAt)"
                      @click="emit('open-record', m.id)"
                    ><span class="size-2.5 rotate-45 rounded-[1px] bg-primary" />{{ m.percent }}%</Button>
                    <Button
                      v-else
                      type="button"
                      variant="link"
                      size="xs"
                      class="absolute left-3 top-1 h-auto border-0 p-0 text-xs font-normal text-muted-foreground hover:text-foreground"
                      @click="m.dueAt ? focusDay(m.dueAt) : emit('open-record', m.id)"
                    >
                      {{ m.dueAt ? dayWithYear(m.dueAt) : t('Без срока') }} · {{ m.percent }}%
                    </Button>
                  </div>
                </div>
              </div>
              <div v-if="undatedGroups.length" class="border-b border-border last:border-b-0" data-test="roadmap-undated">
                <div class="grid grid-cols-[12rem_1fr] bg-muted/20">
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    class="sticky left-0 z-10 h-auto w-full justify-start gap-1.5 rounded-none border-0 bg-background px-3 py-2 text-left text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:focus-ring-inset motion-safe:active:translate-y-0"
                    :aria-expanded="undatedOpen"
                    data-test="roadmap-undated-toggle"
                    @click="undatedOpen = !undatedOpen"
                  >
                    <span aria-hidden="true">{{ undatedOpen ? '▾' : '▸' }}</span>
                    <span>{{ t('Без сроков ·') }} {{ undatedGroups.length }}</span>
                  </Button>
                  <div class="flex items-center px-3 text-xs text-muted-foreground">
                    {{ undatedOpen ? t('Нажмите на строку, чтобы открыть проект справа') : t('Свёрнуто, чтобы не мешать проектам со сроками') }}
                  </div>
                </div>
                <template v-if="undatedOpen">
                  <div
                    v-for="p in undatedGroups" :key="p.id"
                    class="grid grid-cols-[12rem_1fr] border-t border-border/60"
                    :class="selected.id === p.id ? 'bg-primary/5' : ''"
                    :data-test="`roadmap-undated-item-${p.id}`"
                  >
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      class="sticky left-0 z-10 block h-auto w-full truncate rounded-none border-0 bg-background px-3 py-2 text-left text-sm font-medium text-foreground hover:bg-background hover:underline active:bg-background focus-visible:focus-ring-inset motion-safe:active:translate-y-0 enabled:aria-[pressed=true]:border-transparent enabled:aria-[pressed=true]:bg-background enabled:aria-[pressed=true]:text-foreground"
                      :aria-pressed="selected.id === p.id"
                      :title="p.title"
                      @click="selectedId = p.id"
                    >
                      {{ p.title }}
                      <span class="block text-xs font-normal text-muted-foreground">{{ healthLabel(p.health) }}</span>
                    </Button>
                    <div class="relative min-h-12 overflow-hidden">
                      <span class="absolute left-3 top-4 text-xs text-muted-foreground">{{ t('Без срока') }}</span>
                    </div>
                  </div>
                </template>
              </div>
            </div>
          </div>
        </div>
        <p class="text-xs text-muted-foreground">{{ t('Цвет полосы показывает последнюю оценку проекта. Ромб отмечает срок вехи') }}{{ openReleases.length ? t(', полоса с заливкой — релиз продукта') : '' }}{{ t('. Для переноса перетащите полосу или выберите дату в панели проекта.') }}</p>
      </div>

      <aside class="space-y-4 rounded-lg border border-border p-4" :aria-label="t('Выбранный проект')">
        <Button
          type="button"
          variant="link"
          size="sm"
          class="h-auto max-w-full justify-start whitespace-normal border-0 p-0 text-left text-sm font-semibold text-foreground [overflow-wrap:anywhere]"
          @click="emit('open-record', selected.id)"
        >{{ selected.title }} ↗</Button>
        <div>
          <span class="text-xs text-muted-foreground">{{ dayWithYear(selected.startAt) || t('Без даты начала') }} — {{ dayWithYear(selected.dueAt) || t('Без срока') }}</span>
          <form v-if="selected.canEdit && selected.dueAt" class="mt-2 flex gap-2" @submit.prevent="applyDate">
            <input v-model="dueInput" type="date" class="min-w-0 rounded border border-control bg-background px-2" :aria-label="t('Новый срок')" required />
            <Button type="submit" variant="outline" size="sm" :disabled="saving || !dueInput || dueInput === localDateInput(selected.dueAt)">{{ t('Перенести') }}</Button>
          </form>
        </div>
        <div>
          <h3 class="font-medium">{{ t('Последний апдейт') }}</h3>
          <span class="text-xs" :class="healthOption(selected.health)?.pillClass">{{ healthLabel(selected.health) }} {{ dayWithYear(selected.publishedAt) }}</span>
          <p v-if="selected.summary" class="mt-1 whitespace-pre-line break-words">{{ selected.summary }}</p>
        </div>
        <div v-if="selectedReleases.length" data-test="roadmap-project-releases">
          <h3 class="font-medium">{{ t('Релизы продукта') }}</h3>
          <div v-for="r in selectedReleases" :key="r.id" class="mt-2">
            <Button
              type="button"
              variant="link"
              size="xs"
              class="block h-auto w-full whitespace-normal border-0 p-0 text-left text-xs font-normal text-foreground"
              @click="emit('open-board', r.boardId)"
            >{{ releaseTitle(r) }} · {{ doneText(r) }} · {{ dayWithYear(r.endsOn) || t('Без срока') }}</Button>
            <DevReleaseShares v-if="showsShares(r)" class="mt-1.5" :release="r" />
          </div>
          <p class="mt-1.5 text-xs text-muted-foreground">{{ t('Готовность —') }} {{ t(RELEASE_SCOPE_NOTE) }}.</p>
        </div>
        <div><h3 class="font-medium">{{ t('Вехи') }}</h3>
          <p v-if="!selectedMilestones.length" class="text-xs text-muted-foreground">{{ t('Нет вех') }}</p>
          <Button
            v-for="m in selectedMilestones"
            :key="m.id"
            type="button"
            variant="link"
            size="xs"
            class="mt-1 block h-auto w-full whitespace-normal border-0 p-0 text-left text-xs font-normal text-foreground"
            @click="emit('open-record', m.id)"
          >{{ m.title }} · {{ m.percent }}% · {{ dayWithYear(m.dueAt) || t('Без срока') }}</Button>
        </div>
        <div><h3 class="font-medium">{{ t('Зависимости') }}</h3>
          <p v-if="!dependencies.length" class="text-xs text-muted-foreground">{{ t('Нет видимых зависимостей') }}</p>
          <p v-for="link in dependencies" :key="link.before + '-' + link.after" class="mt-1 text-xs">
            <Button type="button" variant="link" size="xs" class="inline h-auto whitespace-normal border-0 p-0 text-left text-xs font-normal text-foreground underline" @click="emit('open-record', link.before)">{{ link.source }}</Button> {{ t('блокирует') }} <Button type="button" variant="link" size="xs" class="inline h-auto whitespace-normal border-0 p-0 text-left text-xs font-normal text-foreground underline" @click="emit('open-record', link.after)">{{ link.target }}</Button>
          </p>
        </div>
        <div><h3 class="font-medium">{{ t('Ёмкость команды на неделю') }}</h3>
          <p v-if="teamLoading" role="status">{{ t('Загрузка…') }}</p>
          <p v-else-if="teamError" role="alert" class="text-destructive">{{ teamError }}</p>
          <p v-else-if="!team.length" class="text-xs text-muted-foreground">{{ t('Нет сотрудников с открытыми задачами') }}</p>
          <div v-for="u in team" :key="u.userId" class="mt-1.5 flex items-center justify-between gap-2 text-xs">
            <span class="flex min-w-0 items-center gap-1.5">
              <PersonAvatar :name="u.name" class="size-5 shrink-0 text-[10px]" aria-hidden="true" />
              <span class="truncate">{{ u.name }}</span>
            </span>
            <span class="shrink-0 tabular-nums" :class="u.overloaded ? 'text-destructive' : ''">{{ u.workloadUnits }} / {{ u.capacityUnits }} {{ u.capacity.mode === 'hours' ? t('ч') : t('зад.') }}</span>
          </div>
        </div>
      </aside>
    </div>
  </section>
</template>
