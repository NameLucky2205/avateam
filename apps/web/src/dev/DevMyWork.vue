<script setup lang="ts">
// «Моя работа» — личный экран раздела «Разработка» (GitLab #388): что ждёт решения,
// мои задачи спринта, что делают для меня другие и что дошло до прода — без захода в проекты.
//
// Состав и порядок блоков — списками в my-work.ts. Блок без данных не показывается.
import { computed, onMounted, ref, watch } from 'vue';
import { api, type Board, type CalendarEvent, type TaskListScope } from '../api';
import type { MyWork, WorkDecision, WorkReview, WorkTask } from '../api/dev-my-work';
import { currentUser } from '../auth';
import type { Person } from '../lib/people';
import { CheckCircle2, ExternalLink, Loader2, Plus, RefreshCw } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { compactDayWithYear } from './dev-dates';
import DevBlockedMoveDialog from './DevBlockedMoveDialog.vue';
import DevSelect from './DevSelect.vue';
import DevTag from './DevTag.vue';
import DevTermHint from './DevTermHint.vue';
import DevMyTasks from './DevMyTasks.vue';
import { PHONE_ROW } from './phone-row';
import MyWorkNewTask from './MyWorkNewTask.vue';
import MyWorkRow from './MyWorkRow.vue';
import {
  blocksForRoles, deadlineLabel, dueMilestonesOf, hasEstimates, meetingDay, productReleasesOf, roleSummaryLabel, safeHttpUrl, scopeCount, SCOPES, shownTaskIds, sprintAction, sprintProgress, waitingAction, WAITING_SHORT,
  type MainBlock, type SideBlock,
} from './my-work';
import { RELEASE_SCOPE_NOTE } from './product-release';
import { myBoardTasksHint } from './report-labels';
import { useCompleteTask } from './use-complete-task';
import { t as tr, intlLocale, tp } from '@/i18n';

const props = defineProps<{ boards: readonly Board[]; users: Person[]; lastBoardId: number | null }>();
const emit = defineEmits<{
  (e: 'open-record', id: number): void;
  (e: 'open-board', boardId: number): void;
  (e: 'open-intake', projectId: number | null): void;
  (e: 'open-releases'): void;
  (e: 'created'): void;
}>();

const staff = computed(() => currentUser.value != null && currentUser.value.isStaff !== false);
/** Задачи конкретного коллеги — администратору, как и в остальных списках (жучки №76, №78). */
const privileged = computed(() => ['owner', 'admin'].includes(currentUser.value?.role ?? ''));
const people = computed(() => props.users.filter((p) => p.kind !== 'client' && p.status !== 'deleted'));

const scope = ref<TaskListScope>('mine');
const employee = ref<number | null>(null);
const work = ref<MyWork | null>(null);
const meetings = ref<CalendarEvent[]>([]);
const loading = ref(true);
const loadError = ref('');
const creating = ref(false);
/** «Я жду от других» раскрыт целиком; обновление экрана его не сворачивает. */
const waitingOpen = ref(false);
/** Сколько задач в списке «на досках»; null — ещё не знаем. */
const restTotal = ref<number | null>(null);
const list = ref<InstanceType<typeof DevMyTasks> | null>(null);
/** Список живёт и внутри перебора блоков, где обычная ссылка стала бы массивом. */
const setList = (el: unknown): void => { list.value = el as InstanceType<typeof DevMyTasks> | null; };
const blockerDialog = ref<InstanceType<typeof DevBlockedMoveDialog> | null>(null);
/** Новый номер пересоздаёт окно вопроса: запоздалое «да» после обновления ничего не завершит. */
const generation = ref(0);

async function load(): Promise<void> {
  const request = ++generation.value;
  loading.value = true;
  loadError.value = '';
  try {
    const next = await api.devMyWork.read();
    if (request === generation.value) work.value = next;
  } catch (e) {
    if (request === generation.value) loadError.value = e instanceof Error ? e.message : tr('Не удалось собрать вашу работу');
  } finally {
    if (request === generation.value) loading.value = false;
  }
}
async function loadMeetings(): Promise<void> {
  const user = currentUser.value?.id;
  try {
    const { items } = await api.devMyWork.meetings();
    if (currentUser.value?.id === user) meetings.value = items;
  } catch {
    // Календарь — не работа: не ответил, значит блока встреч просто нет.
    meetings.value = [];
  }
}
async function refresh(): Promise<void> {
  await Promise.all([load(), loadMeetings(), list.value?.reload()]);
}

onMounted(() => { void load(); void loadMeetings(); });
watch([() => currentUser.value?.id, staff], () => {
  scope.value = 'mine';
  employee.value = null;
  work.value = null;
  meetings.value = [];
  restTotal.value = null;
  waitingOpen.value = false;
  void load();
  void loadMeetings();
});

function pickScope(next: TaskListScope): void {
  scope.value = next;
  employee.value = null;
}
const employeeChoices = computed(() => people.value.map((p) => ({ value: p.id as number | null, label: p.name || p.login })));
function pickEmployee(id: number | null): void {
  if (id == null) return;
  employee.value = id;
  scope.value = 'user';
}
const employeeName = computed(() => people.value.find((p) => p.id === employee.value)?.name ?? tr('сотрудника'));
const listTitle = computed(() => (scope.value === 'user'
  ? tr('Задачи: {v0}', { v0: employeeName.value }) : tr(SCOPES.find((s) => s.key === scope.value)?.label ?? '')));

const { completing, complete } = useCompleteTask(blockerDialog, refresh);

const shown = computed(() => shownTaskIds(work.value));
const waitingRows = computed(() => {
  const items = work.value?.waiting.items ?? [];
  return waitingOpen.value ? items : items.slice(0, WAITING_SHORT);
});
const waitingExtra = computed(() => Math.max(0, (work.value?.waiting.items.length ?? 0) - WAITING_SHORT));
const decisionsTotal = computed(() => work.value?.decisions.total ?? 0);
const reviewsTotal = computed(() => work.value?.reviews?.total ?? 0);
const roleSummary = computed(() => roleSummaryLabel(work.value?.roles));
const roleLayout = computed(() => blocksForRoles(work.value?.roles));
const subtitle = computed(() => [
  currentUser.value?.name,
  new Date().toLocaleDateString(intlLocale(), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }),
  ...(decisionsTotal.value ? [tr('{v0} {v1} вас', { v0: decisionsTotal.value, v1: tp(decisionsTotal.value, ['дело ждёт', 'дела ждут', 'дел ждут'], ['item awaits', 'items await']) })] : []),
  ...(reviewsTotal.value ? [tr('{v0} на ревью', { v0: reviewsTotal.value })] : []),
].filter(Boolean).join(' · '));

const sprintTitle = computed(() => {
  const names = new Set(work.value?.sprints.map((s) => s.name));
  return names.size === 1 ? tr('Мои задачи · {v0}', { v0: [...names][0] }) : tr('Мои задачи в спринтах');
});
const sprintLeft = computed(() => {
  const sprints = work.value?.sprints ?? [];
  if (sprints.length !== 1) return '';
  const p = sprintProgress(sprints[0]!);
  return tr('осталось {v0} из {v1} {v2}', { v0: p.total - p.done, v1: p.total, v2: p.unit });
});

const productReleases = computed(() => productReleasesOf(work.value));
const dueMilestones = computed(() => dueMilestonesOf(work.value));

const hasBlock: Record<MainBlock | SideBlock, () => boolean> = {
  decisions: () => !!work.value?.decisions.items.length,
  reviews: () => !!work.value?.reviews?.items.length,
  sprint: () => !!work.value?.sprint.items.length,
  waiting: () => !!work.value?.waiting.items.length,
  released: () => !!work.value?.released.items.length,
  // Список показываем и при сбое блоков: прежний экран не должен пропасть вместе с ними.
  rest: () => work.value !== null || !!loadError.value,
  sprints: () => !!work.value?.sprints.length,
  releases: () => productReleases.value.length > 0,
  milestones: () => dueMilestones.value.length > 0,
  meetings: () => meetings.value.length > 0,
};
const mainBlocks = computed(() => roleLayout.value.main.filter((b) => hasBlock[b]()));
const sideBlocks = computed(() => roleLayout.value.side.filter((b) => hasBlock[b]()));
const nothing = computed(() => work.value !== null && !loading.value && restTotal.value === 0
  && mainBlocks.value.every((b) => b === 'rest'));

function placeOf(t: WorkTask): string {
  const place = t.projectName ?? t.boardName;
  // Спринтов несколько — по заголовку блока не понять, из какого задача.
  return (work.value?.sprints.length ?? 0) > 1 && t.sprintName ? `${place} · ${t.sprintName}` : place;
}
function waitingNote(t: WorkTask): string {
  return [t.projectName ?? t.boardName, t.assignees.map((a) => a.name).join(', ') || tr('без исполнителя')].join(' · ');
}
function decisionText(d: WorkDecision): string {
  const place = d.projectName ?? tr('без проекта');
  if (d.kind === 'delete') return tr('{v0} · удалить просит {v1}', { v0: place, v1: d.by ?? tr('коллега') });
  return d.at
    ? tr('{v0} · во входящих с {v1}', { v0: place, v1: compactDayWithYear(d.at) })
    : tr('{v0} · во входящих', { v0: place });
}
function reviewMeta(r: WorkReview): string {
  const branch = r.sourceBranch && r.targetBranch ? `${r.sourceBranch} → ${r.targetBranch}` : r.sourceBranch;
  return [r.projectName ?? r.repoName, r.author, branch, tr('обновлён {v0}', { v0: compactDayWithYear(r.updatedAt) })].filter(Boolean).join(' · ');
}
function meetingTime(e: CalendarEvent): string {
  return e.allDay ? tr('весь день') : new Date(e.startAt).toLocaleTimeString(intlLocale(), { hour: '2-digit', minute: '2-digit' });
}
const releasePercent = (r: { total: number; completed: number }): number => (r.total ? Math.floor((100 * r.completed) / r.total) : 0);

const pill = 'inline-flex h-8 cursor-pointer items-center gap-1 rounded-full border px-3 text-xs font-medium transition-colors focus-visible:focus-ring';
const pillOn = 'border-primary/30 bg-primary/10 text-primary';
const pillOff = 'border-control bg-surface-card text-muted-foreground hover:border-control-hover hover:text-foreground';
const blockHead = 'flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border/60 bg-muted/50 px-4 py-2 text-xs text-muted-foreground';
const blockTitle = 'min-w-0 grow basis-full truncate sm:basis-0 font-semibold uppercase tracking-wide';
const headLink = 'h-auto min-h-6 rounded p-0';
</script>

<template>
  <div class="min-h-0 w-full flex-1 overflow-y-auto pb-6" data-test="my-work">
    <header class="flex flex-wrap items-start gap-x-4 gap-y-2">
      <div class="min-w-0 grow basis-full sm:basis-0">
        <div class="flex flex-wrap items-center gap-2">
          <h1 class="text-xl font-semibold">{{ tr('Моя работа') }}</h1>
          <span
            v-if="roleSummary"
            data-test="my-work-roles"
            :title="tr('Порядок блоков экрана подстроен под ваши роли в проектах')"
            class="rounded-full border border-border/70 bg-muted/60 px-2 py-0.5 text-xs text-muted-foreground"
          >{{ roleSummary }}</span>
        </div>
        <p class="mt-0.5 text-xs text-muted-foreground" data-test="my-work-subtitle">{{ subtitle }}</p>
      </div>
      <Button type="button" variant="ghost" size="sm" :disabled="loading" @click="refresh">
        <RefreshCw :class="loading ? 'animate-spin' : ''" /> {{ tr('Обновить всё') }} </Button>
      <Button type="button" variant="default" size="sm" data-test="my-work-create" @click="creating = true"><Plus /> {{ tr('Новая задача') }}</Button>
    </header>

    <div v-if="staff" role="group" :aria-label="tr('Чьи задачи показать')" class="mt-3 flex flex-wrap gap-2" :class="PHONE_ROW">
      <Button
        v-for="s in SCOPES" :key="s.key" type="button" variant="outline" size="sm"
        :selected="scope === s.key" :aria-pressed="scope === s.key"
        class="gap-1 rounded-full text-xs"
        :class="scope === s.key ? '' : 'text-muted-foreground hover:text-foreground'"
        @click="pickScope(s.key)"
      >{{ tr(s.label) }}<span v-if="scopeCount(work, s.key) !== null" class="tabular-nums"> · {{ scopeCount(work, s.key) }}</span></Button>
      <DevSelect
        v-if="privileged" data-test="my-work-employee" :aria-label="tr('Задачи сотрудника')" :placeholder="tr('Задачи сотрудника')"
        :options="employeeChoices" :model-value="employee" :class="[pill, 'w-auto max-w-56', scope === 'user' ? pillOn : pillOff]"
        @update:model-value="pickEmployee"
      />
    </div>

    <DevMyTasks
      v-if="scope !== 'mine'" :ref="setList" class="mt-4" :scope="scope" :user-id="employee"
      :title="listTitle" :hint="tr('по всем доступным доскам')" @open-record="(id) => emit('open-record', id)"
    />

    <template v-else>
      <p v-if="loadError" role="alert" class="mt-4 flex flex-wrap items-center gap-2 rounded-card border border-status-danger-border bg-status-danger-bg px-4 py-3 text-sm text-status-danger-fg">
        {{ loadError }}
        <Button type="button" variant="link" size="xs" class="h-auto min-h-6 p-0 text-sm text-current underline" @click="refresh">{{ tr('Повторить') }}</Button>
      </p>
      <div v-else-if="!work" class="flex items-center gap-2 p-6 text-sm text-muted-foreground">
        <Loader2 class="size-4 animate-spin" /> {{ tr('Собираем вашу работу…') }} </div>

      <DevBlockedMoveDialog :key="generation" ref="blockerDialog" />

      <div class="mt-4 grid items-start gap-4" :class="sideBlocks.length ? 'xl:grid-cols-[minmax(0,1fr)_21rem] min-[2200px]:grid-cols-[minmax(0,1fr)_32rem]' : ''">
        <div class="grid min-w-0 gap-4">
          <Card v-if="nothing" class="flex flex-col items-center gap-2 p-10 text-center" data-test="my-work-empty">
            <CheckCircle2 class="size-8 text-status-success-fg" />
            <p class="font-medium">{{ tr('Сейчас вас ничего не ждёт') }}</p>
            <p class="max-w-md text-sm text-muted-foreground"> {{ tr('На вас нет открытых задач на досках, и никто не ждёт вашего решения. Возьмите задачу с доски проекта или запишите новую.') }} </p>
          </Card>

          <template v-for="block in mainBlocks" :key="block">
            <section v-if="block === 'decisions'" aria-labelledby="my-work-decisions" class="@container" data-test="block-decisions">
              <h2 id="my-work-decisions" class="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground"> {{ tr('Ждёт вашего решения ·') }} {{ decisionsTotal }}
              </h2>
              <div class="grid gap-3 @lg:grid-cols-2 @4xl:grid-cols-3">
                <Card v-for="d in work!.decisions.items" :key="`${d.kind}-${d.id}`" class="flex flex-col gap-1.5 p-4">
                  <DevTag :tone="d.kind === 'delete' ? 'danger' : 'info'">{{ d.kind === 'delete' ? tr('Просят удалить') : tr('Разбор входящих') }}</DevTag>
                  <p class="line-clamp-2 break-words text-sm font-medium" :title="d.title">{{ d.title }}</p>
                  <p class="text-xs text-muted-foreground">{{ d.key }} · {{ decisionText(d) }}</p>
                  <div class="mt-auto flex flex-wrap gap-2 pt-1.5">
                    <Button v-if="d.kind === 'intake'" type="button" variant="default" size="sm" @click="emit('open-intake', d.projectId)">{{ tr('Разобрать') }}</Button>
                    <Button type="button" size="sm" variant="outline" @click="emit('open-record', d.id)">{{ tr('Открыть') }}</Button>
                  </div>
                </Card>
              </div>
            </section>

            <Card v-else-if="block === 'reviews'" class="@container overflow-hidden" data-test="block-reviews">
              <div :class="blockHead">
                <h2 :class="blockTitle">{{ tr('Ждут моего ревью ·') }} {{ work!.reviews!.total }}</h2>
                <span>{{ tr('открытые MR из GitLab') }}</span>
              </div>
              <article
                v-for="r in work!.reviews!.items"
                :key="`${r.repoId}-${r.iid}`"
                data-test="review-row"
                class="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-border/60 px-4 py-2.5 text-sm first:border-t-0"
              >
                <div class="min-w-0 flex-1 basis-56">
                  <div class="flex flex-wrap items-center gap-1.5">
                    <span class="shrink-0 rounded border border-border/70 bg-muted/60 px-1.5 py-px font-mono text-xs text-muted-foreground">!{{ r.iid }}</span>
                    <p class="min-w-0 truncate font-medium text-foreground" :title="r.title">{{ r.title }}</p>
                  </div>
                  <p class="mt-0.5 truncate text-xs text-muted-foreground" :title="reviewMeta(r)">{{ reviewMeta(r) }}</p>
                </div>
                <div class="flex shrink-0 flex-wrap items-center gap-2">
                  <Button
                    v-if="r.recordId !== null && r.recordKey"
                    type="button"
                    variant="outline"
                    size="xs"
                    data-test="review-open-task"
                    class="px-2"
                    :title="r.recordTitle ?? r.recordKey"
                    @click="emit('open-record', r.recordId)"
                  >{{ r.recordKey }}</Button>
                  <a
                    v-if="safeHttpUrl(r.url)"
                    :href="safeHttpUrl(r.url)!"
                    target="_blank"
                    rel="noopener noreferrer"
                    data-test="review-open-mr"
                    class="inline-flex min-h-7 items-center gap-1 rounded border border-primary/30 bg-primary/10 px-2.5 text-xs font-medium text-primary transition-colors hover:bg-primary/15 focus-visible:focus-ring"
                  > {{ tr('Открыть MR') }} <ExternalLink class="size-3" aria-hidden="true" />
                  </a>
                </div>
              </article>
            </Card>

            <Card v-else-if="block === 'sprint'" class="@container overflow-hidden" data-test="block-sprint">
              <div :class="blockHead">
                <h2 :class="blockTitle">{{ sprintTitle }} · {{ work!.sprint.total }}</h2>
                <span v-if="sprintLeft">{{ sprintLeft }}</span>
                <Button v-if="work!.sprints.length === 1" type="button" variant="link" size="xs" :class="headLink" @click="emit('open-board', work!.sprints[0]!.boardId)">{{ tr('Открыть спринт') }}</Button>
              </div>
              <MyWorkRow
                v-for="t in work!.sprint.items" :key="t.id" :task="t" completable :completing="completing" v-bind="sprintAction(t)" :note="placeOf(t)" :estimates="hasEstimates(work!.sprint.items)"
                @open="emit('open-record', t.id)" @act="emit('open-record', t.id)" @complete="(event) => complete(t, event)"
              />
            </Card>

            <Card v-else-if="block === 'waiting'" class="@container overflow-hidden" data-test="block-waiting">
              <div :class="blockHead">
                <h2 :class="blockTitle">{{ tr('Я жду от других ·') }} {{ work!.waiting.total }}</h2>
                <Button v-if="work!.waiting.total > work!.waiting.items.length" type="button" variant="link" size="xs" :class="headLink" @click="pickScope('created')">{{ tr('Все поставленные мной') }}</Button>
              </div>
              <MyWorkRow
                v-for="t in waitingRows" :key="t.id" :task="t" :note="waitingNote(t)"
                v-bind="waitingAction(t)" :estimates="hasEstimates(waitingRows)"
                @open="emit('open-record', t.id)" @act="emit('open-record', t.id)"
              />
              <div v-if="waitingExtra" class="border-t border-border/60 px-4 py-2">
                <Button type="button" variant="link" size="xs" :class="headLink" :aria-expanded="waitingOpen" @click="waitingOpen = !waitingOpen">
                  {{ waitingOpen ? tr('Свернуть') : tr('Показать ещё {v0}', { v0: waitingExtra }) }}
                </Button>
              </div>
            </Card>

            <Card v-else-if="block === 'released'" class="@container overflow-hidden" data-test="block-released">
              <div :class="blockHead">
                <h2 :class="blockTitle">{{ tr('Моё дошло до прода ·') }} {{ work!.released.total }}</h2>
                <span>{{ work!.sprints.length ? tr('с начала спринта') : tr('за две недели') }}{{ tr(', по данным о выкладках') }}</span>
              </div>
              <MyWorkRow
                v-for="t in work!.released.items" :key="t.id" :task="t" :completing="completing" :note="placeOf(t)" :estimates="hasEstimates(work!.released.items)"
                :action="t.statusActive === false ? tr('Открыть') : tr('Завершить')"
                :need="t.statusActive !== false ? tr('на проде — проверьте и закройте') : undefined"
                @open="emit('open-record', t.id)"
                @act="(event) => t.statusActive === false ? emit('open-record', t.id) : complete(t, event)"
              />
            </Card>

            <DevMyTasks
              v-else-if="block === 'rest'" :ref="setList" scope="mine" :exclude="shown" quiet-empty
              :title="work?.sprint.items.length ? tr('Остальные мои задачи') : tr('Мои задачи на досках')" :hint="`· ${tr(myBoardTasksHint)}`"
              @open-record="(id) => emit('open-record', id)" @completed="load" @loaded="(n) => restTotal = n"
            />
          </template>
        </div>

        <aside v-if="sideBlocks.length" class="grid min-w-0 gap-4 md:grid-cols-2 xl:grid-cols-1" :aria-label="tr('Спринт, релизы, вехи и встречи')">
          <template v-for="block in sideBlocks" :key="block">
            <template v-if="block === 'sprints'">
              <Card v-for="s in work!.sprints.slice(0, 3)" :key="`${s.boardId}-${s.id}`" class="p-4" data-test="block-my-sprint">
                <Button
                  type="button" variant="ghost" size="sm"
                  class="block h-auto w-full rounded p-0 text-left font-normal whitespace-normal hover:bg-transparent active:bg-transparent motion-safe:active:translate-y-0"
                  @click="emit('open-board', s.boardId)"
                >
                  <span class="flex items-baseline justify-between gap-2 text-xs text-muted-foreground">
                    <span class="truncate font-semibold uppercase tracking-wide">{{ tr('Мой спринт ·') }} {{ s.name }}</span>
                    <span v-if="s.endsOn" class="shrink-0">{{ tr('до') }} {{ compactDayWithYear(s.endsOn) }}</span>
                  </span>
                  <span class="mt-2 block text-sm">
                    <span class="text-xl font-semibold tabular-nums">{{ sprintProgress(s).done }}</span> {{ tr('из') }} {{ sprintProgress(s).total }} {{ sprintProgress(s).unit }}
                  </span>
                </Button>
                <Progress class="mt-2" :model-value="sprintProgress(s).percent" :aria-label="tr('Сделано {v0}%', { v0: sprintProgress(s).percent })" />
                <p class="mt-2 text-xs" :class="deadlineLabel(s.endsOn).late ? 'text-destructive' : 'text-muted-foreground'">
                  {{ s.boardName }} · {{ deadlineLabel(s.endsOn).text }}
                </p>
              </Card>
            </template>

            <Card v-else-if="block === 'releases'" class="p-4" data-test="block-releases">
              <div class="flex items-center justify-between gap-2 text-xs">
                <div class="flex items-center gap-1">
                  <h2 class="font-semibold uppercase tracking-wide text-muted-foreground">{{ tr('Релизы продуктов') }}</h2>
                  <DevTermHint term="release" />
                </div>
                <Button type="button" variant="link" size="xs" :class="headLink" @click="emit('open-releases')">{{ tr('Все') }}</Button>
              </div>
              <Button
                v-for="r in productReleases" :key="r.id" type="button" variant="ghost" size="sm"
                class="mt-3 block h-auto w-full rounded p-0 text-left font-normal whitespace-normal hover:bg-transparent active:bg-transparent motion-safe:active:translate-y-0"
                @click="emit('open-board', r.boardId)"
              >
                <span class="flex items-baseline justify-between gap-2 text-sm">
                  <span class="min-w-0 truncate font-medium" :title="r.title">{{ r.title }}</span>
                  <span v-if="r.dueAt" class="shrink-0 text-xs tabular-nums text-muted-foreground">{{ compactDayWithYear(r.dueAt) }}</span>
                </span>
                <Progress class="mt-1.5 h-1.5" :model-value="releasePercent(r)" :aria-label="tr('Готово {v0}%', { v0: releasePercent(r) })" />
                <span class="mt-1 flex items-baseline justify-between gap-2 text-xs text-muted-foreground">
                  <span class="min-w-0 truncate">{{ r.projectName ?? tr('Без проекта') }}{{ r.total ? tr(' · {v0} из {v1}', { v0: r.completed, v1: r.total }) : '' }}</span>
                  <span class="shrink-0" :class="deadlineLabel(r.dueAt).late ? 'font-medium text-destructive' : ''">{{ deadlineLabel(r.dueAt).text }}</span>
                </span>
              </Button>
              <p class="mt-3 text-xs text-muted-foreground" data-test="releases-scope">{{ tr('Готовность —') }} {{ tr(RELEASE_SCOPE_NOTE) }}.</p>
            </Card>

            <Card v-else-if="block === 'milestones'" class="p-4" data-test="block-milestones">
              <div class="flex items-center justify-between gap-2 text-xs">
                <h2 class="font-semibold uppercase tracking-wide text-muted-foreground">{{ tr('Вехи') }}</h2>
                <Button type="button" variant="link" size="xs" :class="headLink" @click="emit('open-releases')">{{ tr('Все') }}</Button>
              </div>
              <Button
                v-for="m in dueMilestones" :key="m.id" type="button" variant="ghost" size="sm"
                class="mt-3 block h-auto w-full rounded p-0 text-left font-normal whitespace-normal hover:bg-transparent active:bg-transparent motion-safe:active:translate-y-0"
                @click="emit('open-record', m.id)"
              >
                <span class="flex items-baseline justify-between gap-2 text-sm">
                  <span class="flex min-w-0 items-center gap-1.5">
                    <DevTag tone="neutral" class="shrink-0">{{ tr('Веха') }}</DevTag>
                    <span class="min-w-0 truncate font-medium" :title="m.title">{{ m.title }}</span>
                  </span>
                  <span v-if="m.dueAt" class="shrink-0 text-xs tabular-nums text-muted-foreground">{{ compactDayWithYear(m.dueAt) }}</span>
                </span>
                <Progress class="mt-1.5 h-1.5" :model-value="releasePercent(m)" :aria-label="tr('Готово {v0}%', { v0: releasePercent(m) })" />
                <span class="mt-1 flex items-baseline justify-between gap-2 text-xs text-muted-foreground">
                  <span class="min-w-0 truncate">{{ m.projectName ?? tr('Без проекта') }}{{ m.total ? tr(' · {v0} из {v1}', { v0: m.completed, v1: m.total }) : '' }}</span>
                  <span class="shrink-0" :class="deadlineLabel(m.dueAt).late ? 'font-medium text-destructive' : ''">{{ deadlineLabel(m.dueAt).text }}</span>
                </span>
              </Button>
            </Card>

            <Card v-else class="p-4" data-test="block-meetings">
              <h2 class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{{ tr('Ближайшие встречи') }}</h2>
              <ul class="mt-2 grid gap-2.5">
                <li v-for="e in meetings" :key="e.id" class="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-2 text-sm">
                  <span class="text-xs text-muted-foreground">
                    {{ meetingDay(e.startAt) }}<br /><span class="tabular-nums text-foreground">{{ meetingTime(e) }}</span>
                  </span>
                  <span class="min-w-0">
                    <Button
                      v-if="e.recordId" type="button" variant="link" size="xs"
                      class="h-auto min-h-6 max-w-full justify-start p-0 text-left text-sm text-foreground"
                      @click="emit('open-record', e.recordId)"
                    ><span class="truncate">{{ e.title }}</span></Button>
                    <span v-else class="block truncate font-medium" :title="e.title">{{ e.title }}</span>
                    <span v-if="e.location" class="block truncate text-xs text-muted-foreground" :title="e.location">{{ e.location }}</span>
                  </span>
                </li>
              </ul>
            </Card>
          </template>
        </aside>
      </div>
    </template>

    <MyWorkNewTask
      v-model:open="creating" :boards="boards" :users="users" :last-board-id="lastBoardId"
      @created="() => { emit('created'); void refresh(); }"
    />
  </div>
</template>
