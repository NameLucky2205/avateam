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
import { plural } from './intake-rows';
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
  { value: null as string | null, label: 'Текущие спринты' },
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
    { key: 'over', n: over.value.length, text: over.value.length ? `${plural(over.value.length, 'перегружен', 'перегружены', 'перегружены')}: ${someNames(over.value)}` : 'перегруженных нет', tone: 'text-status-danger-fg' },
    { key: 'free', n: free.value.length, text: free.value.length ? `есть запас, всего ${unitText(Math.round(spare * 10) / 10, v.unit)}` : 'запаса ни у кого нет', tone: '' },
    { key: 'unassigned', n: v.unassigned.length, text: `${plural(v.unassigned.length, 'задача', 'задачи', 'задач')} без исполнителя`, tone: '' },
    { key: 'away', n: away.value.length, text: !away.value.length ? 'в отпуске сейчас' : away.value.length === 1 ? `в отпуске до ${ddmm(until!)}` : `в отпуске, первый до ${ddmm(until!)}`, tone: '' },
  ];
});

/** Сверка со «Спринтом»: те же очки, разложенные по людям. */
const totals = computed(() => {
  const v = view.value!;
  const sum = (of: 'total' | 'onPeople' | 'unassigned' | 'cancelled' | 'unestimated'): number => Math.round(v.sums.reduce((n, s) => n + s[of], 0) * 10) / 10;
  return [
    `В спринтах ${unitText(sum('total'), v.unit)}: на людях ${points(sum('onPeople'))}, без исполнителя ${points(sum('unassigned'))}${sum('cancelled') ? `, отменено ${points(sum('cancelled'))}` : ''}.`,
    ...(sum('unestimated') ? [`Без оценки — ${tasksText(sum('unestimated'))}${v.unit === 'points' ? ': в очки это не вошло' : ''}.`] : []),
    'Считаются только проекты, которые вам видны.',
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
    if (guard.isCurrent(ticket)) error.value = e instanceof Error ? e.message : 'Не удалось посчитать загрузку';
  }
}

const busyId = ref<number | null>(null);
const busy = computed(() => busyId.value !== null);
const nameOf = (id: number): string => data.value?.people.find((p) => p.userId === id)?.name ?? 'исполнителю';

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
      failed.push(`${task.key}: ${e instanceof Error ? e.message : 'не удалось назначить'}`);
    }
  }
  if (done) toast.success(list.length === 1 ? `${list[0]!.task.key} → ${nameOf(list[0]!.to)}` : `Назначено: ${tasksText(done)}`);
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
  toast.success('Ёмкость сохранена');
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

const pill = 'gap-1 rounded-full shadow-none motion-safe:active:translate-y-0';
const pillOff = 'text-muted-foreground hover:text-foreground';
const caption = 'text-[11px] font-semibold uppercase tracking-wide text-muted-foreground';
</script>

<template>
  <div v-if="weekly" class="min-h-0 flex-1 overflow-y-auto" data-test="people-weekly">
    <div class="mb-2 flex flex-wrap items-center gap-2">
      <Button type="button" variant="outline" size="sm" data-test="people-back" @click="closeWeekly"><ArrowLeft /> К спринтам</Button>
      <DevReportSlice v-model:slice="slice" v-model:discipline="discipline" />
    </div>
    <DevWorkloadView :boards="boards" :slice="slice" :discipline="discipline || null" @open-record="(id) => emit('open-record', id)" />
  </div>

  <div v-else class="min-h-0 w-full flex-1 overflow-y-auto overflow-x-hidden pb-6" data-test="people-load">
    <header class="flex flex-wrap items-start gap-x-4 gap-y-2">
      <div class="min-w-0 grow basis-full lg:basis-0">
        <h1 class="text-xl font-semibold">Люди и загрузка</h1>
        <p v-if="view" class="mt-0.5 text-xs text-muted-foreground" data-test="people-subtitle">
          {{ headcount(rows) }} в {{ view.sums.length === 1 ? 'спринте' : 'текущих спринтах' }} · ёмкость уже с учётом отпусков и дежурств
        </p>
      </div>
      <div class="flex min-w-0 max-w-full items-center gap-1" :class="PHONE_ROW">
        <DevSelect
          v-if="sprintOptions.length > 2" data-test="people-sprint" class="w-auto max-w-60" aria-label="Спринт"
          :options="sprintOptions" :model-value="sprintKey" @update:model-value="pickSprint"
        />
        <Button type="button" variant="ghost" size="sm" data-test="people-weekly-open" @click="weekly = true">Неделя и прогноз</Button>
        <Button type="button" variant="ghost" size="sm" data-test="people-what-if" @click="whatIfOpen = true">Что если…</Button>
        <Button type="button" variant="outline" size="sm" data-test="people-capacity" :disabled="!data" @click="capacityOpen = true">Ёмкость и отпуска</Button>
      </div>
    </header>

    <p v-if="error" role="alert" class="mt-4 flex flex-wrap items-center gap-2 rounded-card border border-status-danger-border bg-status-danger-bg px-4 py-3 text-sm text-status-danger-fg">
      {{ error }} <Button type="button" variant="link" size="xs" class="h-auto border-0 p-0 text-sm font-medium text-status-danger-fg underline" @click="load">Повторить</Button>
    </p>
    <div v-if="!view && !error" class="flex items-center gap-2 p-6 text-sm text-muted-foreground"><Loader2 class="size-4 animate-spin" /> Считаем загрузку…</div>

    <template v-if="view">
      <Card v-if="!sprints.length" class="mt-4 p-8 text-center" data-test="people-no-sprints">
        <p class="font-medium">{{ data!.sprints.length ? 'У выбранного продукта спринт сейчас не идёт' : 'Сейчас не идёт ни один спринт' }}</p>
        <p class="mx-auto mt-1 max-w-md text-sm text-muted-foreground">Запустите спринт на доске проекта — здесь появится, кто сколько взял. Загрузка по неделям и прогноз доступны и без спринта.</p>
        <Button type="button" class="mt-3" size="sm" variant="outline" @click="weekly = true">Неделя и прогноз</Button>
      </Card>

      <template v-else>
        <dl class="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Card v-for="s in stats" :key="s.key" class="flex flex-col-reverse justify-end px-4 py-3" :data-test="`stat-${s.key}`">
            <dt class="mt-1 text-xs text-muted-foreground">{{ s.text }}</dt>
            <dd class="text-xl font-semibold tabular-nums" :class="s.n ? s.tone : ''">{{ s.n }}</dd>
          </Card>
        </dl>

        <div class="mt-4 flex flex-wrap items-center gap-2" :class="PHONE_ROW" role="group" aria-label="Кого показать">
          <Button
            v-for="c in chips" :key="c.key" type="button" variant="outline" size="sm" :selected="filter === c.key" :aria-pressed="filter === c.key"
            :class="[pill, filter !== c.key && pillOff]" :data-test="`chip-${c.key}`" @click="filter = c.key"
          >{{ c.label }}<span class="tabular-nums"> · {{ c.count }}</span></Button>
          <div v-if="!view.why" class="flex items-center gap-2 md:ml-auto" role="group" aria-label="В чём считать">
            <Button type="button" variant="outline" size="sm" :selected="!inTasks" :aria-pressed="!inTasks" :class="[pill, inTasks && pillOff]" data-test="unit-points" @click="inTasks = false">В очках</Button>
            <Button type="button" variant="outline" size="sm" :selected="inTasks" :aria-pressed="inTasks" :class="[pill, !inTasks && pillOff]" data-test="unit-tasks" @click="inTasks = true">В задачах</Button>
          </div>
        </div>
        <p v-if="view.why" class="mt-2 text-xs text-muted-foreground" data-test="people-why">
          Считаем в задачах: {{ view.why }}. Ёмкость — личная норма задач в неделю на длину спринта.
        </p>
        <p v-if="narrowed" class="mt-2 text-xs text-muted-foreground" data-test="people-one-sprint">{{ sprintKey ? 'Показан один спринт' : 'Показан выбранный продукт' }}: работа человека в других спринтах сюда не вошла.</p>

        <!-- На широком окне советы и задачи без исполнителя стоят рядом с таблицей, а не под ней. -->
        <div class="mt-3 grid items-start gap-4 min-[2200px]:grid-cols-[minmax(0,1fr)_34rem]">
        <div class="min-w-0">
        <Card class="@container overflow-hidden" data-test="people-table">
          <div class="load-head hidden bg-muted/50 px-4 py-2.5 @3xl:grid" :class="caption" aria-hidden="true">
            <span /><span>Человек</span><span>Взято в спринт, {{ view.unit === 'points' ? 'очки' : 'задачи' }}</span><span>Из ёмкости</span><span>Над чем сейчас</span><span>Итог</span><span />
          </div>
          <ul>
            <PeopleLoadRow
              v-for="r in shownRows" :key="r.person.userId" :row="r" :view="view" :scale="scale" :colors="colors" :open="opened.has(r.person.userId)" :busy-id="busyId"
              @toggle="toggle(r.person.userId)" @open-record="(id) => emit('open-record', id)" @move="(task, to) => move([{ task, to }])" @capacity="editCapacity(r.person)"
            />
          </ul>
          <p v-if="!shownRows.length" class="border-t border-border/60 px-4 py-6 text-center text-sm text-muted-foreground">{{ rows.length ? 'Под этот отбор никто не подходит' : 'В этих спринтах ещё никого нет' }}</p>
          <div v-if="view.outside.length && filter === 'all'" class="border-t border-border/60">
            <div class="flex items-center gap-3 px-4 py-2.5">
              <p class="min-w-0 flex-1 text-xs text-muted-foreground">{{ narrowed ? 'Не заняты здесь' : 'Вне спринтов' }} ещё {{ view.outside.length }}: {{ view.outside.slice(0, 3).map((p) => p.name).join(', ') }}{{ view.outside.length > 3 ? ' и другие' : '' }}</p>
              <Button type="button" variant="ghost" size="sm" :aria-expanded="outsideOpen" data-test="people-outside" @click="outsideOpen = !outsideOpen">{{ outsideOpen ? 'Свернуть' : 'Показать' }}</Button>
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
          <span class="inline-flex items-center gap-1.5"><span class="h-2 w-3 rounded-xs bg-destructive" />сверх ёмкости</span>
          <span class="inline-flex items-center gap-1.5"><span class="h-3.5 w-0.5 bg-[var(--color-border-strong)]" />граница ёмкости</span>
        </div>
        <p class="mt-1.5 text-xs text-muted-foreground" data-test="people-totals">{{ totals }}</p>
        </div>

        <div class="grid min-w-0 gap-4 lg:grid-cols-2 min-[2200px]:grid-cols-1" data-test="people-side">
          <Card class="min-w-0 self-start overflow-hidden" data-test="people-unassigned">
            <div class="flex min-h-11 items-center gap-3 border-b border-border/60 bg-muted/50 px-4">
              <h2 class="flex-1" :class="caption">Без исполнителя · {{ view.unassigned.length }}</h2>
              <Button v-if="view.unassigned.length > 1" type="button" variant="ghost" size="sm" data-test="people-share" :disabled="busy" @click="shareOpen = true">Раздать</Button>
            </div>
            <ul v-if="view.unassigned.length" class="divide-y divide-border/60">
              <li v-for="t in unassignedOpen ? view.unassigned : view.unassigned.slice(0, UNASSIGNED_SHOWN)" :key="t.id" class="flex items-center gap-3 px-4 py-3" :data-test="`unassigned-${t.id}`">
                <div class="min-w-0 flex-1">
                  <Button
                    type="button"
                    variant="link"
                    size="xs"
                    class="h-auto max-w-full justify-start whitespace-normal rounded border-0 p-0 text-left text-sm font-normal text-foreground"
                    @click="emit('open-record', t.id)"
                  ><span class="line-clamp-2 break-words">{{ t.title }}</span></Button>
                  <p class="mt-0.5 truncate text-xs text-muted-foreground">{{ t.key }} · {{ sprintNames.get(t.sprintKey) }}</p>
                </div>
                <span v-if="view.unit === 'points'" class="shrink-0 whitespace-nowrap text-xs tabular-nums text-muted-foreground">{{ t.estimate == null ? 'без оценки' : `${points(valueOf(t, 'points'))} оч.` }}</span>
                <LoadAssignMenu :view="view" :task="t" label="Назначить" :busy="busyId === t.id" @pick="(to) => move([{ task: t, to }])" />
              </li>
            </ul>
            <p v-else class="px-4 py-6 text-sm text-muted-foreground">У каждой задачи спринта есть исполнитель.</p>
            <div v-if="view.unassigned.length > UNASSIGNED_SHOWN" class="border-t border-border/60 px-4 py-2">
              <Button type="button" variant="ghost" size="sm" :aria-expanded="unassignedOpen" @click="unassignedOpen = !unassignedOpen">{{ unassignedOpen ? 'Свернуть' : `Показать ещё ${view.unassigned.length - UNASSIGNED_SHOWN}` }}</Button>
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
      <DialogContent class="sm:max-w-2xl" description="Как изменится загрузка, если добавить задачи">
        <DialogHeader><DialogTitle>Что если…</DialogTitle></DialogHeader>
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
