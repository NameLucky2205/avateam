<script setup lang="ts">
// «Люди и загрузка» (GitLab #395): кто сколько взял в идущие спринты, кому тяжело,
// у кого есть место и кому отдать задачу. Счёт — в people-load.ts. Прежний вид с
// недельной нормой и прогнозом цел: «Неделя и прогноз».
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { api, type Board, type LoadPerson, type LoadTask, type PeopleLoad, type ReportSlice } from '../api';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { toast } from '@/components/ui/sonner';
import { ArrowLeft, Loader2 } from '@/components/icons';
import { createLatestGuard } from '../lib/latest';
import { ddmm, tasksText } from './backlog-rows';
import DevCapacityModal from './DevCapacityModal.vue';
import DevReportSlice from './DevReportSlice.vue';
import DevSelect from './DevSelect.vue';
import DevWhatIf from './DevWhatIf.vue';
import DevWorkloadView from './DevWorkloadView.vue';
import LoadAdvice from './LoadAdvice.vue';
import LoadAssignMenu from './LoadAssignMenu.vue';
import LoadCapacityList from './LoadCapacityList.vue';
import LoadShareOut from './LoadShareOut.vue';
import {
  barScale, headcount, loadChips, loadView, matchesLoad, outsideNote, ownerOf, points, productOf, rolesText, someNames, sprintsIn, sprintTitle, unitText,
  valueOf, type LoadFilter,
} from './people-load';
import PeopleLoadRow from './PeopleLoadRow.vue';
import PersonAvatar from './PersonAvatar.vue';
import { PHONE_ROW } from './phone-row';
import { t, tp } from '@/i18n';

const props = defineProps<{
  boards: Board[];
  /** Проекты выбранного продукта; null — все. */
  projectIds?: ReadonlySet<number> | null;
}>();
const emit = defineEmits<{ (e: 'open-record', id: number): void; (e: 'open-board', boardId: number): void }>();

const data = ref<PeopleLoad | null>(null);
const error = ref('');
const guard = createLatestGuard();

const weekly = ref(false);
const slice = ref<ReportSlice>('all');
const discipline = ref('');

const sprintKey = ref<string | null>(null);
const inTasks = ref(false);
const filter = ref<LoadFilter>('all');
const opened = reactive(new Set<number>());
const outsideOpen = ref(false);
const unassignedOpen = ref(false);
const whatIfOpen = ref(false);
const capacityOpen = ref(false);
const shareOpen = ref(false);
const editing = ref<(LoadPerson & { capacity: NonNullable<LoadPerson['capacity']> }) | null>(null);
/** Окно ёмкости открыли из списка — после него список возвращается. */
let backToList = false;

const UNASSIGNED_SHOWN = 5;
// Красноватые цвета рядом с красным «сверх ёмкости» путаются, поэтому их здесь нет.
const PRODUCT_COLORS = ['--color-data-2', '--color-data-1', '--color-data-7', '--color-data-5', '--color-data-3'];

const view = computed(() => data.value && loadView(data.value, sprintKey.value, inTasks.value, props.projectIds ?? null));
/** Спринты выбранного продукта. */
const sprints = computed(() => sprintsIn(data.value?.sprints ?? [], props.projectIds ?? null));
const narrowed = computed(() => sprintKey.value !== null || sprints.value.length < (data.value?.sprints.length ?? 0));
const rows = computed(() => view.value?.rows ?? []);
const shownRows = computed(() => rows.value.filter((r) => matchesLoad(r, filter.value)));
const scale = computed(() => barScale(rows.value));
const chips = computed(() => loadChips(rows.value));
const over = computed(() => rows.value.filter((r) => r.state === 'over'));
const free = computed(() => rows.value.filter((r) => r.state === 'free'));
const away = computed(() => data.value?.people.filter((p) => p.capacity?.onVacation) ?? []);
const sprintOptions = computed(() => [
  { value: null as string | null, label: t('Текущие спринты') },
  ...sprints.value.map((s) => ({ value: s.key as string | null, label: sprintTitle(s) })),
]);
const sprintNames = computed(() => new Map(data.value?.sprints.map((s) => [s.key, sprintTitle(s)]) ?? []));
/** Цвет продукта один и тот же, какой бы спринт ни выбрали. */
const products = computed(() => [...new Map((data.value?.sprints ?? []).map((s) => { const p = productOf(s); return [p.key, p.name] as const; })).entries()]
  .map(([key, name], i) => ({ key, name, color: `var(${PRODUCT_COLORS[i] ?? '--color-data-8'})` })));
const colors = computed(() => new Map(products.value.map((p) => [p.key, p.color])));
const legend = computed(() => products.value.filter((p) => rows.value.some((r) => r.products.some((x) => x.key === p.key))));

const stats = computed(() => {
  const v = view.value!;
  const spare = free.value.reduce((n, r) => n + r.free, 0);
  const until = away.value.map((p) => p.capacity!.vacationTo!).sort()[0];
  return [
    { key: 'over', n: over.value.length, text: over.value.length ? `${tp(over.value.length, ['перегружен', 'перегружены', 'перегружены'], ['overloaded', 'overloaded'])}: ${someNames(over.value)}` : t('перегруженных нет'), tone: 'text-status-danger-fg' },
    { key: 'free', n: free.value.length, text: free.value.length ? t('есть запас, всего {v0}', { v0: unitText(Math.round(spare * 10) / 10, v.unit) }) : t('запаса ни у кого нет'), tone: '' },
    { key: 'unassigned', n: v.unassigned.length, text: t('{v0} без исполнителя', { v0: tp(v.unassigned.length, ['задача', 'задачи', 'задач'], ['task', 'tasks']) }), tone: '' },
    { key: 'away', n: away.value.length, text: !away.value.length ? t('в отпуске сейчас') : away.value.length === 1 ? t('в отпуске до {v0}', { v0: ddmm(until!) }) : t('в отпуске, первый до {v0}', { v0: ddmm(until!) }), tone: '' },
  ];
});

/** Сверка со «Спринтом»: те же очки, разложенные по людям. */
const totals = computed(() => {
  const v = view.value!;
  const sum = (of: 'total' | 'onPeople' | 'unassigned' | 'cancelled' | 'unestimated'): number => Math.round(v.sums.reduce((n, s) => n + s[of], 0) * 10) / 10;
  const cancelledSuffix = sum('cancelled') ? t(', отменено {v0}', { v0: points(sum('cancelled')) }) : '';
  return [
    t('В спринтах {v0}: на людях {v1}, без исполнителя {v2}{v3}.', {
      v0: unitText(sum('total'), v.unit),
      v1: points(sum('onPeople')),
      v2: points(sum('unassigned')),
      v3: cancelledSuffix,
    }),
    ...(sum('unestimated') ? [t('Без оценки — {v0}{v1}.', { v0: tasksText(sum('unestimated')), v1: v.unit === 'points' ? t(': в очки это не вошло') : '' })] : []),
    t('Считаются только проекты, которые вам видны.'),
  ].join(' ');
});

/** Спринт закончился или он другого продукта — показываем все. */
function keepSprint(): void {
  if (sprintKey.value && !sprints.value.some((s) => s.key === sprintKey.value)) pickSprint(null);
}
watch(() => props.projectIds, keepSprint);

async function load(): Promise<void> {
  const ticket = guard.begin();
  error.value = '';
  try {
    const result = await api.devForecast.peopleLoad();
    if (!guard.isCurrent(ticket)) return;
    data.value = result;
    keepSprint();
  } catch (e) {
    if (guard.isCurrent(ticket)) error.value = e instanceof Error ? e.message : t('Не удалось посчитать загрузку');
  }
}

const busyId = ref<number | null>(null);
const busy = computed(() => busyId.value !== null);
const nameOf = (id: number): string => data.value?.people.find((p) => p.userId === id)?.name ?? t('исполнителю');

/** Назначить или передать. По одной: отказ на одной задаче не отменяет остальные, и видно, на какой. */
async function move(list: Array<{ task: LoadTask; to: number }>): Promise<void> {
  if (busy.value) return;
  const failed: string[] = [];
  let done = 0;
  for (const { task, to } of list) {
    busyId.value = task.id;
    try {
      await api.devForecast.reassign({ recordId: task.id, fromUserId: ownerOf(task), toUserId: to });
      done += 1;
    } catch (e) {
      failed.push(`${task.key}: ${e instanceof Error ? e.message : t('не удалось назначить')}`);
    }
  }
  if (done) toast.success(list.length === 1 ? `${list[0]!.task.key} → ${nameOf(list[0]!.to)}` : t('Назначено: {v0}', { v0: tasksText(done) }));
  if (failed.length) toast.error(failed.join('\n'));
  shareOpen.value = false;
  await load();
  busyId.value = null;
}

function toggle(id: number): void {
  if (!opened.delete(id)) opened.add(id);
}
function editCapacity(person: LoadPerson, fromList = false): void {
  if (!person.capacity) return;
  backToList = fromList;
  // Окно ёмкости прежнего образца: два окна сразу отбирают друг у друга фокус.
  capacityOpen.value = false;
  editing.value = { ...person, capacity: person.capacity };
}
function closeCapacity(): void {
  editing.value = null;
  capacityOpen.value = backToList;
}
async function onCapacitySaved(): Promise<void> {
  toast.success(t('Ёмкость сохранена'));
  await load();
  closeCapacity();
}
function pickSprint(key: string | null): void {
  sprintKey.value = key;
  filter.value = 'all';
}
/** Вернулись с недельного вида — там могли переназначить задачи. */
function closeWeekly(): void {
  weekly.value = false;
  void load();
}

onMounted(load);

const singleProjectId = computed<number | null>(() =>
  (props.projectIds && props.projectIds.size === 1 ? [...props.projectIds][0]! : null),
);

const pill = 'gap-1 rounded-full shadow-none motion-safe:active:translate-y-0';
const pillOff = 'text-muted-foreground hover:text-foreground';
const caption = 'text-xs font-semibold uppercase tracking-wide text-muted-foreground';
</script>

<template>
  <div v-if="weekly" class="min-h-0 flex-1 overflow-y-auto" data-test="people-weekly">
    <div class="mb-2 flex flex-wrap items-center gap-2">
      <Button type="button" variant="outline" size="sm" data-test="people-back" @click="closeWeekly"><ArrowLeft /> {{ t('К спринтам') }}</Button>
      <DevReportSlice v-model:slice="slice" v-model:discipline="discipline" />
    </div>
    <DevWorkloadView
      :boards="boards"
      :project-id="singleProjectId"
      :project-ids="projectIds ?? null"
      :slice="slice"
      :discipline="discipline || null"
      @open-record="(id) => emit('open-record', id)"
    />
  </div>

  <div v-else class="min-h-0 w-full flex-1 overflow-y-auto overflow-x-hidden pb-6" data-test="people-load">
    <header class="flex flex-wrap items-start gap-x-4 gap-y-2">
      <div class="min-w-0 grow basis-full lg:basis-0">
        <h1 class="text-xl font-semibold">{{ t('Люди и загрузка') }}</h1>
        <p v-if="view" class="mt-0.5 text-xs text-muted-foreground" data-test="people-subtitle">
          {{ headcount(rows) }} {{ t('в') }} {{ view.sums.length === 1 ? t('спринте') : t('текущих спринтах') }} {{ t('· ёмкость уже с учётом отпусков и дежурств') }} </p>
      </div>
      <div class="flex min-w-0 max-w-full items-center gap-1" :class="PHONE_ROW">
        <DevSelect
          v-if="sprintOptions.length > 2" data-test="people-sprint" class="w-auto max-w-60" :aria-label="t('Спринт')"
          :options="sprintOptions" :model-value="sprintKey" @update:model-value="pickSprint"
        />
        <Button type="button" variant="ghost" size="sm" data-test="people-weekly-open" @click="weekly = true">{{ t('Неделя и прогноз') }}</Button>
        <Button type="button" variant="ghost" size="sm" data-test="people-what-if" @click="whatIfOpen = true">{{ t('Что если…') }}</Button>
        <Button type="button" variant="outline" size="sm" data-test="people-capacity" :disabled="!data" @click="capacityOpen = true">{{ t('Ёмкость и отпуска') }}</Button>
      </div>
    </header>

    <p v-if="error" role="alert" class="mt-4 flex flex-wrap items-center gap-2 rounded-card border border-status-danger-border bg-status-danger-bg px-4 py-3 text-sm text-status-danger-fg">
      {{ error }} <Button type="button" variant="link" size="xs" class="h-auto border-0 p-0 text-sm font-medium text-status-danger-fg underline" @click="load">{{ t('Повторить') }}</Button>
    </p>
    <div v-if="!view && !error" class="flex items-center gap-2 p-6 text-sm text-muted-foreground"><Loader2 class="size-4 animate-spin" /> {{ t('Считаем загрузку…') }}</div>

    <template v-if="view">
      <Card v-if="!sprints.length" class="mt-4 p-8 text-center" data-test="people-no-sprints">
        <p class="font-medium">{{ data!.sprints.length ? t('У выбранного продукта спринт сейчас не идёт') : t('Сейчас не идёт ни один спринт') }}</p>
        <p class="mx-auto mt-1 max-w-md text-sm text-muted-foreground">{{ t('Запустите спринт на доске проекта — здесь появится, кто сколько взял. Загрузка по неделям и прогноз доступны и без спринта.') }}</p>
        <Button type="button" class="mt-3" size="sm" variant="outline" @click="weekly = true">{{ t('Неделя и прогноз') }}</Button>
      </Card>

      <template v-else>
        <dl class="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Card v-for="s in stats" :key="s.key" class="flex flex-col-reverse justify-end px-4 py-3" :data-test="`stat-${s.key}`">
            <dt class="mt-1 text-xs text-muted-foreground">{{ s.text }}</dt>
            <dd class="text-xl font-semibold tabular-nums" :class="s.n ? s.tone : ''">{{ s.n }}</dd>
          </Card>
        </dl>

        <div class="mt-4 flex flex-wrap items-center gap-2" :class="PHONE_ROW" role="group" :aria-label="t('Кого показать')">
          <Button
            v-for="c in chips" :key="c.key" type="button" variant="outline" size="sm" :selected="filter === c.key" :aria-pressed="filter === c.key"
            :class="[pill, filter !== c.key && pillOff]" :data-test="`chip-${c.key}`" @click="filter = c.key"
          >{{ c.label }}<span class="tabular-nums"> · {{ c.count }}</span></Button>
          <div v-if="!view.why" class="flex items-center gap-2 md:ml-auto" role="group" :aria-label="t('В чём считать')">
            <Button type="button" variant="outline" size="sm" :selected="!inTasks" :aria-pressed="!inTasks" :class="[pill, inTasks && pillOff]" data-test="unit-points" @click="inTasks = false">{{ t('В очках') }}</Button>
            <Button type="button" variant="outline" size="sm" :selected="inTasks" :aria-pressed="inTasks" :class="[pill, !inTasks && pillOff]" data-test="unit-tasks" @click="inTasks = true">{{ t('В задачах') }}</Button>
          </div>
        </div>
        <p v-if="view.why" class="mt-2 text-xs text-muted-foreground" data-test="people-why"> {{ t('Считаем в задачах:') }} {{ view.why }}{{ t('. Ёмкость — личная норма задач в неделю на длину спринта.') }} </p>
        <p v-if="narrowed" class="mt-2 text-xs text-muted-foreground" data-test="people-one-sprint">{{ sprintKey ? t('Показан один спринт') : t('Показан выбранный продукт') }}{{ t(': работа человека в других спринтах сюда не вошла.') }}</p>

        <!-- На широком окне советы и задачи без исполнителя стоят рядом с таблицей, а не под ней. -->
        <div class="mt-3 grid items-start gap-4 min-[2200px]:grid-cols-[minmax(0,1fr)_34rem]">
        <div class="min-w-0">
        <Card class="@container overflow-hidden" data-test="people-table">
          <div class="load-head hidden bg-muted/50 px-4 py-2.5 @3xl:grid" :class="caption" aria-hidden="true">
            <span /><span>{{ t('Человек') }}</span><span>{{ t('Взято в спринт,') }} {{ view.unit === 'points' ? t('очки') : t('задачи') }}</span><span>{{ t('Из ёмкости') }}</span><span>{{ t('Над чем сейчас') }}</span><span>{{ t('Итог') }}</span><span />
          </div>
          <ul>
            <PeopleLoadRow
              v-for="r in shownRows" :key="r.person.userId" :row="r" :view="view" :scale="scale" :colors="colors" :open="opened.has(r.person.userId)" :busy-id="busyId"
              @toggle="toggle(r.person.userId)" @open-record="(id) => emit('open-record', id)" @move="(task, to) => move([{ task, to }])" @capacity="editCapacity(r.person)"
            />
          </ul>
          <p v-if="!shownRows.length" class="border-t border-border/60 px-4 py-6 text-center text-sm text-muted-foreground">{{ rows.length ? t('Под этот отбор никто не подходит') : t('В этих спринтах ещё никого нет') }}</p>
          <div v-if="view.outside.length && filter === 'all'" class="border-t border-border/60">
            <div class="flex items-center gap-3 px-4 py-2.5">
              <p class="min-w-0 flex-1 text-xs text-muted-foreground">{{ narrowed ? t('Не заняты здесь') : t('Вне спринтов') }} {{ t('ещё') }} {{ view.outside.length }}: {{ view.outside.slice(0, 3).map((p) => p.name).join(', ') }}{{ view.outside.length > 3 ? t(' и другие') : '' }}</p>
              <Button type="button" variant="ghost" size="sm" :aria-expanded="outsideOpen" data-test="people-outside" @click="outsideOpen = !outsideOpen">{{ outsideOpen ? t('Свернуть') : t('Показать') }}</Button>
            </div>
            <ul v-if="outsideOpen" class="grid gap-x-6 border-t border-border/60 px-4 py-2 @3xl:grid-cols-2">
              <li v-for="p in view.outside" :key="p.userId" class="flex items-center gap-3 py-1.5">
                <PersonAvatar :name="p.name" :kind="p.kind === 'agent' ? 'agent' : 'person'" class="size-8 text-xs" />
                <div class="min-w-0 flex-1">
                  <p class="truncate text-sm">{{ p.name }} <span class="text-xs text-muted-foreground">· {{ rolesText(p) }}</span></p>
                  <p class="truncate text-xs text-muted-foreground">{{ outsideNote(p) }}</p>
                </div>
              </li>
            </ul>
          </div>
        </Card>

        <div class="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
          <span v-for="p in legend" :key="p.key" class="inline-flex items-center gap-1.5"><span class="h-2 w-3 rounded-xs" :style="{ backgroundColor: p.color }" />{{ p.name }}</span>
          <span class="inline-flex items-center gap-1.5"><span class="h-2 w-3 rounded-xs bg-destructive" />{{ t('сверх ёмкости') }}</span>
          <span class="inline-flex items-center gap-1.5"><span class="h-3.5 w-0.5 bg-[var(--color-border-strong)]" />{{ t('граница ёмкости') }}</span>
        </div>
        <p class="mt-1.5 text-xs text-muted-foreground" data-test="people-totals">{{ totals }}</p>
        </div>

        <div class="grid min-w-0 gap-4 lg:grid-cols-2 min-[2200px]:grid-cols-1" data-test="people-side">
          <Card class="min-w-0 self-start overflow-hidden" data-test="people-unassigned">
            <div class="flex min-h-11 items-center gap-3 border-b border-border/60 bg-muted/50 px-4">
              <h2 class="flex-1" :class="caption">{{ t('Без исполнителя ·') }} {{ view.unassigned.length }}</h2>
              <Button v-if="view.unassigned.length > 1" type="button" variant="ghost" size="sm" data-test="people-share" :disabled="busy" @click="shareOpen = true">{{ t('Раздать') }}</Button>
            </div>
            <ul v-if="view.unassigned.length" class="divide-y divide-border/60">
              <li v-for="task in unassignedOpen ? view.unassigned : view.unassigned.slice(0, UNASSIGNED_SHOWN)" :key="task.id" class="flex items-center gap-3 px-4 py-3" :data-test="`unassigned-${task.id}`">
                <div class="min-w-0 flex-1">
                  <Button
                    type="button"
                    variant="link"
                    size="xs"
                    class="h-auto max-w-full justify-start whitespace-normal rounded border-0 p-0 text-left text-sm font-normal text-foreground"
                    @click="emit('open-record', task.id)"
                  ><span class="line-clamp-2 break-words">{{ task.title }}</span></Button>
                  <p class="mt-0.5 truncate text-xs text-muted-foreground">{{ task.key }} · {{ sprintNames.get(task.sprintKey) }}</p>
                </div>
                <span v-if="view.unit === 'points'" class="shrink-0 whitespace-nowrap text-xs tabular-nums text-muted-foreground">{{ task.estimate == null ? t('без оценки') : t('{v0} оч.', { v0: points(valueOf(task, 'points')) }) }}</span>
                <LoadAssignMenu :view="view" :task="task" :label="t('Назначить')" :busy="busyId === task.id" @pick="(to) => move([{ task, to }])" />
              </li>
            </ul>
            <p v-else class="px-4 py-6 text-sm text-muted-foreground">{{ t('У каждой задачи спринта есть исполнитель.') }}</p>
            <div v-if="view.unassigned.length > UNASSIGNED_SHOWN" class="border-t border-border/60 px-4 py-2">
              <Button type="button" variant="ghost" size="sm" :aria-expanded="unassignedOpen" @click="unassignedOpen = !unassignedOpen">{{ unassignedOpen ? t('Свернуть') : t('Показать ещё {v0}', { v0: view.unassigned.length - UNASSIGNED_SHOWN }) }}</Button>
            </div>
          </Card>
          <LoadAdvice
            :view="view" :sprints="sprints" :busy="busy" @move="move"
            @open-record="(id) => emit('open-record', id)" @open-board="(id) => emit('open-board', id)"
          />
        </div>
        </div>
      </template>

      <LoadShareOut v-model:open="shareOpen" :view="view" :busy="busy" @assign="move" @open-record="(id) => emit('open-record', id)" />
      <LoadCapacityList v-model:open="capacityOpen" :people="data!.people" @edit="(p) => editCapacity(p, true)" />
    </template>

    <Dialog v-model:open="whatIfOpen">
      <DialogContent class="sm:max-w-2xl" :description="t('Как изменится загрузка, если добавить задачи')">
        <DialogHeader><DialogTitle>{{ t('Что если…') }}</DialogTitle></DialogHeader>
        <DevWhatIf />
      </DialogContent>
    </Dialog>
    <DevCapacityModal :person="editing" @close="closeCapacity" @saved="onCapacitySaved" />
  </div>
</template>

<style scoped>
/* Те же колонки, что у строки в PeopleLoadRow.vue. */
.load-head { gap: 0 1rem; grid-template-columns: 2rem minmax(0, 1.2fr) minmax(0, 1.5fr) 5.5rem minmax(0, 2.4fr) 8.5rem 1.75rem; }
</style>
