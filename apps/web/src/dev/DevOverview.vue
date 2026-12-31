<script setup lang="ts">
// «Обзор проекта» (GitLab #390): где сейчас работа, что требует внимания и что
// произошло. Экран сам ничего не считает: числа приходят с сервера теми же
// функциями, что и у «Разбора», «Бэклога», спринта и релиза, а этапы выкладки — из
// «Кода и выкладки». Прежняя карточка проекта целиком живёт внизу, в «О проекте».
import { computed, onMounted, ref, watch } from 'vue';
import { api, type Board, type ProjectAnalyticsDetail, type ProjectHealthSummaryItem } from '../api';
import type { CodePath } from '../api/dev-code';
import type { ProjectOverview } from '../api/dev-overview';
import { isAgent, type Person } from '../lib/people';
import { recordPath } from '../records/record-link';
import { CheckCircle2, Loader2, Plus, RefreshCw } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import DevDecisionsSection from './DevDecisionsSection.vue';
import DevDeliveriesSection from './DevDeliveriesSection.vue';
import MeetingOutcomesSection from './MeetingOutcomesSection.vue';
import DevProjectAbout from './DevProjectAbout.vue';
import type { ProjectActions } from './DevProjects.vue';
import DevTag from './DevTag.vue';
import MyWorkNewTask from './MyWorkNewTask.vue';
import PersonAvatar from './PersonAvatar.vue';
import { milestoneForecast, points, tasksText } from './backlog-rows';
import type { DevScreen } from './board-start';
import { dayWithYear } from './dev-dates';
import { deadlineLabel, sprintProgress } from './my-work';
import { attentionRows, feedRows, HEALTH_TONE, sprintInfo, sprintOutlook, stageCards, stepParts, teamText, when, type OverviewTarget } from './overview-view';
import { releaseTitle, RELEASE_SCOPE_NOTE } from './product-release';
import { projectKindLabel } from './project-code';
import { healthOption } from './project-health';
import { timeLeftText } from './sprint-view';
import { t, tp } from '@/i18n';

const props = defineProps<{
  projectId: number;
  boards: readonly Board[];
  users: Person[];
  lastBoardId: number | null;
  actions: ProjectActions | null;
}>();
const emit = defineEmits<{
  (e: 'open-record', id: number): void;
  (e: 'open-screen', screen: DevScreen): void;
  (e: 'open-board', boardId: number): void;
  (e: 'open-page', pageId: number): void;
  (e: 'open-project', projectId: number): void;
  (e: 'open-release', boardId: number): void;
  (e: 'open-version', productId: number | null): void;
  (e: 'project-named', projectId: number, name: string): void;
  (e: 'manage', action: keyof ProjectActions, projectId: number): void;
  (e: 'created'): void;
  (e: 'changed'): void;
}>();

const ATTENTION_SHORT = 7;
const FEED_SHORT = 5;

const overview = ref<ProjectOverview | null>(null);
const code = ref<CodePath | null>(null);
const detail = ref<ProjectAnalyticsDetail | null>(null);
const health = ref<ProjectHealthSummaryItem | null>(null);
const loading = ref(false);
const error = ref('');
const missing = ref(false);
const now = ref(Date.now());
const allAttention = ref(false);
const allEvents = ref(false);
const creating = ref(false);
const about = ref<InstanceType<typeof DevProjectAbout> | null>(null);

// Экран пересоздаётся на каждый проект (:key), поэтому чужой ответ сюда не попадёт,
// а вот запоздавший ответ прошлого «Обновить» — мог бы.
let request = 0;
async function load(): Promise<void> {
  const mine = ++request;
  loading.value = true;
  error.value = '';
  // Карточка проекта и код — свои запросы: GitLab-часть бывает долгой и не держит остальное.
  void loadHealth();
  void api.devCode.read(props.projectId).then((next) => { if (mine === request) code.value = next; }, () => undefined);
  const [main, card] = await Promise.allSettled([api.devOverview.read(props.projectId), api.boards.projectDetail(props.projectId)]);
  if (mine !== request) return;
  now.value = Date.now();
  loading.value = false;
  if (main.status === 'fulfilled') overview.value = main.value;
  else error.value = main.reason instanceof Error ? main.reason.message : t('Не удалось собрать обзор проекта');
  if (card.status === 'fulfilled') setDetail(card.value);
  missing.value = main.status === 'rejected' && card.status === 'rejected';
}
function setDetail(next: ProjectAnalyticsDetail): void {
  detail.value = next;
  emit('project-named', props.projectId, next.name);
}
async function reloadDetail(): Promise<void> {
  try { setDetail(await api.boards.projectDetail(props.projectId)); } catch { /* прежняя карточка остаётся на экране */ }
}
function onAboutSaved(): void {
  void reloadDetail();
  emit('changed');
}
async function loadHealth(): Promise<void> {
  try {
    health.value = (await api.devProjectUpdates.healthSummary()).items.find((i) => i.projectId === props.projectId) ?? null;
  } catch { /* здоровье дополняет шапку, без него экран работает */ }
}
onMounted(load);
// Проект переименовали или убрали в архив — шапка не должна показывать старое.
watch(() => props.boards.map((b) => `${b.projectId}:${b.projectName}:${b.closedAt ?? ''}`).join('|'), () => { void reloadDetail(); });

const subtitle = computed(() => {
  const about = detail.value?.code;
  const kind = about?.isProductRoot ? t('Продукт') : projectKindLabel(about?.kind ?? (about?.isProduct ? 'internal' : null));
  return [kind, overview.value && teamText(overview.value.team), about?.repos?.map((r) => r.name).join(', ') || about?.externalUrl].filter(Boolean).join(' · ');
});
const healthMark = computed(() => healthOption(health.value?.health));
const agentIds = computed(() => new Set(props.users.filter(isAgent).map((u) => u.id)));
const agentNames = computed(() => new Set(props.users.filter(isAgent).map((u) => u.name)));
const projectBoards = computed(() => props.boards.filter((b) => b.projectId === props.projectId));
const newTaskBoard = computed(() => (projectBoards.value.some((b) => b.id === props.lastBoardId) ? props.lastBoardId : null));

// --- Полоса пути ---
interface StripCard { key: string; title: string; value: string; note: string; percent?: number; bad?: boolean; go: () => void }
const strip = computed<StripCard[]>(() => {
  const o = overview.value;
  if (!o) return [];
  const cards: StripCard[] = [];
  if (o.intake) {
    cards.push({
      key: 'intake', title: t('Разбор'), value: String(o.intake.total), go: () => emit('open-screen', 'intake'),
      note: o.intake.stale ? t('{v0} старше суток', { v0: o.intake.stale }) : o.intake.total ? t('все свежие') : t('разобрано всё'),
    });
  }
  if (o.backlog) {
    cards.push({
      key: 'backlog', title: t('Бэклог'), value: String(o.backlog.total), go: () => emit('open-screen', 'backlog'),
      note: o.backlog.ready === null ? t('ждут спринта') : o.backlog.total ? t('{v0} {v1} к спринту', { v0: o.backlog.ready, v1: tp(o.backlog.ready, ['готова', 'готовы', 'готовы'], ['ready', 'ready']) }) : t('очередь пуста'),
    });
  }
  for (const s of o.sprints) {
    const p = sprintProgress(s);
    cards.push({
      key: `sprint-${s.source}-${s.id}`, title: s.name, value: t('{v0} из {v1}', { v0: points(p.done), v1: points(p.total) }), percent: p.percent,
      note: timeLeftText(sprintInfo(s), new Date(now.value)) || p.unit, go: () => emit('open-board', s.boardId),
    });
  }
  if (o.flow) {
    const n = o.flow.reduce((sum, s) => sum + s.tasks, 0);
    cards.push({ key: 'flow', title: t('В работе'), value: String(n), note: t('спринт не идёт'), go: () => emit('open-screen', 'board') });
  }
  for (const s of stageCards(code.value, now.value)) {
    cards.push({
      key: s.key, title: s.title, value: s.value, go: () => emit('open-screen', 'code'),
      note: s.state.tone === 'bad' ? `${s.state.label} · ${s.note}` : s.note, bad: s.state.tone === 'bad',
    });
  }
  return cards;
});

// --- Требует внимания ---
const attention = computed(() => (overview.value ? attentionRows(overview.value, code.value, now.value) : []));
const attentionShown = computed(() => (allAttention.value ? attention.value : attention.value.slice(0, ATTENTION_SHORT)));
function go(target: OverviewTarget): void {
  if (target.kind === 'record') emit('open-record', target.id);
  else if (target.kind === 'screen') emit('open-screen', target.screen);
  else window.open(target.href, '_blank', 'noopener,noreferrer');
}

const feed = computed(() => (overview.value ? feedRows(overview.value, code.value, now.value) : []));
const feedShown = computed(() => (allEvents.value ? feed.value : feed.value.slice(0, FEED_SHORT)));

const release = computed(() => overview.value?.release ?? null);
const milestone = computed(() => overview.value?.milestone ?? null);
const milestoneNote = computed(() => milestone.value && milestoneForecast(milestone.value, overview.value?.velocity ?? null, new Date(now.value)));
const staff = computed(() => overview.value?.backlog != null);
const isExternalProject = computed(() => {
  const aboutCode = detail.value?.code;
  return aboutCode?.kind === 'external' || Boolean(aboutCode?.customerRecord) || Boolean(aboutCode?.customer);
});

const head = 'flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border/60 bg-muted/50 px-4 py-2 text-xs text-muted-foreground';
const headTitle = 'min-w-0 grow truncate text-xs font-semibold uppercase tracking-wide';
const headLink = 'h-auto min-h-6 shrink-0 border-0 rounded p-0 text-xs font-medium text-foreground hover:text-primary';
const rowTitle = 'h-auto min-h-6 max-w-full justify-start border-0 rounded px-0 py-0.5 text-left text-sm font-medium whitespace-normal text-foreground hover:text-primary hover:no-underline';
</script>

<template>
  <div class="min-h-0 w-full flex-1 overflow-y-auto pb-6" data-test="dev-overview">
    <p v-if="missing" role="alert" class="p-6 text-sm text-muted-foreground" data-test="overview-missing"> {{ t('Проект не найден или у вас нет к нему доступа. Выберите другой в списке «Проект» наверху.') }} <Button type="button" variant="link" size="xs" class="h-auto min-h-6 border-0 p-0 text-sm font-medium underline" @click="load">{{ t('Повторить') }}</Button>
    </p>

    <div v-else class="grid items-start gap-4" :class="(staff || !overview) && 'xl:grid-cols-[minmax(0,1fr)_25rem] min-[2200px]:grid-cols-[minmax(0,1fr)_34rem] xl:grid-rows-[auto_1fr]'">
      <div class="grid min-w-0 gap-4">
        <header class="flex flex-wrap items-center gap-x-3 gap-y-2">
          <div class="min-w-0 grow basis-full sm:basis-0">
            <div class="flex flex-wrap items-center gap-2">
              <h1 class="min-w-0 break-words text-xl font-semibold sm:text-2xl">{{ detail?.name ?? t('Обзор проекта') }}</h1>
              <Button
                v-if="healthMark"
                type="button"
                variant="ghost"
                size="xs"
                class="h-auto min-h-6 gap-0 rounded-full border-0 p-0 hover:bg-transparent active:bg-transparent motion-safe:active:translate-y-0"
                :title="health?.summary ?? ''"
                data-test="overview-health"
                @click="about?.show('updates')"
              ><DevTag :tone="HEALTH_TONE[healthMark.value]">{{ healthMark.label }}</DevTag></Button>
            </div>
            <p class="mt-0.5 break-words text-xs text-muted-foreground" data-test="overview-subtitle">{{ subtitle }}</p>
          </div>
          <Button type="button" variant="ghost" size="icon-sm" class="hover:bg-transparent enabled:hover:bg-surface-hover disabled:pointer-events-auto disabled:cursor-default" :disabled="loading" :aria-label="t('Обновить')" :title="t('Обновить')" @click="load"><RefreshCw :class="loading ? 'animate-spin' : ''" /></Button>
          <Button as="a" variant="ghost" size="sm" :href="recordPath(projectId)" target="_blank" rel="noopener noreferrer">{{ t('Карточка проекта') }}</Button>
          <Button v-if="projectBoards.length" type="button" variant="default" size="sm" data-test="overview-create" @click="creating = true"><Plus /> {{ t('Новая задача') }}</Button>
        </header>

        <p v-if="error" role="alert" class="flex flex-wrap items-center gap-2 rounded-card border border-status-danger-border bg-status-danger-bg px-4 py-3 text-sm text-status-danger-fg">
          {{ error }}
          <Button type="button" variant="link" size="xs" class="h-auto min-h-6 border-0 p-0 text-sm font-medium text-status-danger-fg underline" @click="load">{{ t('Повторить') }}</Button>
        </p>
        <div v-else-if="!overview" class="flex items-center gap-2 p-6 text-sm text-muted-foreground"><Loader2 class="size-4 animate-spin" /> {{ t('Собираю обзор…') }}</div>

        <template v-if="overview">
          <ol v-if="strip.length" class="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:flex lg:gap-3" :aria-label="t('Путь работы')" data-test="overview-strip">
            <li v-for="c in strip" :key="c.key" class="min-w-0 max-sm:last:odd:col-span-2 lg:flex-1">
              <Button
                type="button"
                variant="outline"
                size="default"
                :data-test="`overview-step-${c.key}`"
                class="flex h-full w-full min-w-0 flex-col items-stretch justify-start gap-0 whitespace-normal rounded-card border-border-card bg-surface-card px-4 py-3 text-left font-normal shadow-card hover:border-control-hover hover:bg-surface-card active:bg-surface-hover motion-safe:active:translate-y-0"
                @click="c.go"
              >
                <span class="w-full truncate text-xs font-semibold uppercase tracking-wide text-muted-foreground" :title="c.title">{{ c.title }}</span>
                <span class="mt-1 w-full truncate text-xl font-semibold tabular-nums" :title="c.value">{{ c.value }}</span>
                <Progress v-if="c.percent !== undefined" class="mb-1 mt-1.5 h-1.5 [&>*]:bg-status-success-icon" :model-value="c.percent" :aria-label="t('Сделано {v0}%', { v0: c.percent })" />
                <span class="mt-0.5 text-xs" :class="c.bad ? 'text-destructive' : 'text-muted-foreground'">{{ c.note }}</span>
              </Button>
            </li>
          </ol>

          <Card v-if="staff || attention.length" class="@container overflow-hidden" data-test="overview-attention">
            <div :class="head">
              <h2 :class="headTitle">{{ t('Требует внимания') }}<template v-if="attention.length"> · {{ attention.length }}</template></h2>
              <span>{{ t('собирается само') }}</span>
            </div>
            <p v-if="!attention.length" class="flex items-center gap-2 px-4 py-6 text-sm text-muted-foreground">
              <CheckCircle2 class="size-5 shrink-0 text-status-success-fg" /> {{ t('Возвратов, блокеров и просрочек нет, разбор не копится.') }} </p>
            <ul v-else class="divide-y divide-border/60">
              <li
                v-for="r in attentionShown" :key="r.key" :data-test="`attention-${r.key}`"
                class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 px-4 py-3 @2xl:grid-cols-[7.5rem_minmax(0,1fr)_10rem_6.5rem]"
              >
                <div class="flex min-w-0"><DevTag :tone="r.mark.tone">{{ r.mark.label }}</DevTag></div>
                <div class="min-w-0 @max-2xl:col-span-2 @max-2xl:row-start-2">
                  <Button type="button" variant="link" size="xs" :class="rowTitle" @click="go(r.open)"><span class="line-clamp-2 break-words">{{ r.title }}</span></Button>
                  <p class="mt-0.5 line-clamp-2 break-words text-xs text-muted-foreground" :title="r.note">{{ r.note }}</p>
                  <p class="mt-0.5 text-xs text-muted-foreground @2xl:hidden">{{ r.who === '—' ? r.whoNote : `${r.who} · ${r.whoNote}` }}</p>
                </div>
                <div class="hidden min-w-0 items-center gap-2 @2xl:flex">
                  <PersonAvatar
                    v-if="r.whoAvatar"
                    :name="r.whoAvatar"
                    :kind="(r.whoAvatarId != null && agentIds.has(r.whoAvatarId)) || agentNames.has(r.whoAvatar) ? 'agent' : 'person'"
                    class="size-6 shrink-0 text-xs"
                    aria-hidden="true"
                  />
                  <div class="min-w-0">
                    <p class="truncate text-sm" :title="r.who">{{ r.who }}</p>
                    <p class="truncate text-xs text-muted-foreground" :title="r.whoNote">{{ r.whoNote }}</p>
                  </div>
                </div>
                <div class="flex justify-end @max-2xl:col-start-2 @max-2xl:row-start-1">
                  <Button type="button" size="sm" variant="outline" :aria-label="`${r.action.label}: ${r.title}`" @click="go(r.action.target)">{{ r.action.label }}</Button>
                </div>
              </li>
            </ul>
            <Button
              v-if="attention.length > ATTENTION_SHORT"
              type="button"
              variant="link"
              size="sm"
              :aria-expanded="allAttention"
              data-test="attention-more"
              class="h-auto w-full justify-start rounded-none border-0 border-t border-border/60 px-4 py-2 text-left text-xs font-medium focus-visible:focus-ring-inset"
              @click="allAttention = !allAttention"
            >{{ allAttention ? t('Свернуть') : t('Показать ещё {v0}', { v0: attention.length - ATTENTION_SHORT }) }}</Button>
          </Card>

          <Card v-for="s in overview.sprints" :key="`${s.source}-${s.id}`" class="overflow-hidden" data-test="overview-sprint">
            <div :class="head">
              <h2 :class="headTitle" :title="s.goal ? t('{v0}. Цель: {v1}', { v0: s.name, v1: s.goal }) : s.name">{{ s.name }}{{ s.goal ? t(' · цель: {v0}', { v0: s.goal }) : '' }}</h2>
              <Button type="button" variant="link" size="xs" :class="headLink" @click="emit('open-board', s.boardId)">{{ t('Открыть спринт') }}</Button>
            </div>
            <div class="px-4 py-3">
              <div v-if="s.steps.length" class="flex h-3 gap-0.5" aria-hidden="true">
                <span v-for="p in stepParts(s.steps)" :key="p.name" class="min-w-1.5 rounded-[3px]" :class="p.cls" :style="{ flexGrow: p.grow, flexBasis: 0 }" />
              </div>
              <ul class="mt-2.5 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground" data-test="overview-sprint-steps">
                <li v-for="p in stepParts(s.steps)" :key="p.name" class="flex items-center gap-1.5 tabular-nums"><span class="size-2 rounded-full" :class="p.cls" aria-hidden="true" />{{ p.name.toLocaleLowerCase('ru') }} {{ p.text }}</li>
                <li v-if="s.cancelled" class="tabular-nums">{{ t('отменено') }} {{ s.cancelled }}</li>
              </ul>
              <p class="mt-2 text-xs text-muted-foreground" data-test="overview-outlook">{{ sprintOutlook(s, overview, new Date(now)) }}</p>
            </div>
          </Card>
          <Card v-if="overview.flow" class="overflow-hidden" data-test="overview-flow">
            <div :class="head">
              <h2 :class="headTitle">{{ t('Сейчас в работе') }}</h2>
              <Button type="button" variant="link" size="xs" :class="headLink" @click="emit('open-screen', 'board')">{{ t('Открыть доску') }}</Button>
            </div>
            <div class="px-4 py-3">
              <template v-if="overview.flow.length">
                <div class="flex h-3 gap-0.5" aria-hidden="true">
                  <span v-for="p in stepParts(overview.flow)" :key="p.name" class="min-w-1.5 rounded-[3px]" :class="p.cls" :style="{ flexGrow: p.grow, flexBasis: 0 }" />
                </div>
                <ul class="mt-2.5 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                  <li v-for="p in stepParts(overview.flow)" :key="p.name" class="flex items-center gap-1.5 tabular-nums"><span class="size-2 rounded-full" :class="p.cls" aria-hidden="true" />{{ p.name.toLocaleLowerCase('ru') }} {{ p.text }}</li>
                </ul>
              </template>
              <p v-else class="text-sm text-muted-foreground">{{ t('Начатых задач нет. Возьмите следующую из бэклога.') }}</p>
            </div>
          </Card>
        </template>
      </div>

      <aside v-if="overview && staff" class="grid min-w-0 gap-4 md:grid-cols-2 xl:row-span-2 xl:grid-cols-1" :aria-label="t('Релиз, события и решения')">
        <Card class="overflow-hidden md:max-xl:col-span-2" data-test="overview-release">
          <div :class="head">
            <h2 :class="headTitle">{{ milestone && !release ? t('Ближайшая веха') : t('Ближайший релиз') }}</h2>
            <Button v-if="release" type="button" variant="link" size="xs" :class="headLink" @click="emit('open-board', release.boardId)">{{ t('Открыть') }}</Button>
            <Button v-else type="button" variant="link" size="xs" :class="headLink" @click="emit('open-screen', 'roadmap')">{{ t('Все релизы') }}</Button>
          </div>
          <div v-if="release" class="px-4 py-3">
            <div class="flex items-start justify-between gap-2">
              <p class="min-w-0 break-words text-lg font-semibold leading-snug">{{ releaseTitle(release) }}</p>
              <DevTag class="mt-0.5 shrink-0" :tone="deadlineLabel(release.endsOn).late ? 'danger' : 'neutral'">{{ deadlineLabel(release.endsOn).text }}</DevTag>
            </div>
            <Progress class="mt-2.5 h-1.5 [&>*]:bg-status-success-icon" :model-value="release.percent" :aria-label="t('Готово {v0}%', { v0: release.percent })" />
            <p class="mt-2 text-xs text-muted-foreground" :title="t(RELEASE_SCOPE_NOTE)">{{ release.total ? t('{v0} из {v1} {v2} · {v3}%', { v0: release.closed, v1: release.total, v2: tp(release.total, ['задачи', 'задач', 'задач'], ['task', 'tasks']), v3: release.percent }) : t('задач в релизе ещё нет') }}</p>
            <p v-if="release.endsOn" class="mt-1 text-xs text-muted-foreground">{{ t('срок') }} {{ dayWithYear(release.endsOn) }}</p>
          </div>
          <div v-else-if="milestone" class="px-4 py-3">
            <Button
              type="button"
              variant="link"
              size="default"
              class="block h-auto max-w-full border-0 rounded p-0 text-left text-lg font-semibold leading-snug whitespace-normal break-words text-foreground hover:text-primary hover:no-underline"
              @click="emit('open-record', milestone.id)"
            >{{ milestone.title }}</Button>
            <p class="mt-1 text-xs text-muted-foreground">{{ t('осталось') }} {{ tasksText(milestone.openTasks) }}<template v-if="milestone.openPoints"> · {{ points(milestone.openPoints) }} {{ t('оч.') }}</template></p>
            <p class="mt-1 text-xs" :class="milestoneNote?.tone === 'warn' ? 'text-destructive' : 'text-muted-foreground'">{{ milestoneNote?.text }}</p>
          </div>
          <p v-else class="px-4 py-4 text-sm text-muted-foreground">{{ t('Открытого релиза нет.') }}</p>
        </Card>

        <Card class="overflow-hidden" data-test="overview-feed">
          <div :class="head">
            <h2 :class="headTitle">{{ t('Что произошло') }}</h2>
            <Button v-if="feed.length > FEED_SHORT" type="button" variant="link" size="xs" :class="headLink" :aria-expanded="allEvents" @click="allEvents = !allEvents">{{ allEvents ? t('Свернуть') : t('Вся лента') }}</Button>
          </div>
          <p v-if="!feed.length" class="px-4 py-4 text-sm text-muted-foreground">{{ t('За две недели ничего не менялось.') }}</p>
          <ul v-else class="divide-y divide-border/60" :class="allEvents && 'max-h-[32rem] overflow-y-auto'">
            <li v-for="e in feedShown" :key="e.key" class="flex items-center gap-3 px-4 py-2.5">
              <PersonAvatar :name="e.by.name" :kind="e.by.kind" class="size-8 shrink-0 text-xs" :title="e.by.name" />
              <div class="min-w-0">
                <Button v-if="e.target" type="button" variant="link" size="xs" :class="rowTitle" @click="go(e.target)"><span class="line-clamp-2 break-words">{{ e.title }}</span></Button>
                <p v-else class="text-sm font-medium">{{ e.title }}</p>
                <p class="line-clamp-2 break-words text-xs text-muted-foreground" :title="e.note">{{ e.note }}</p>
              </div>
            </li>
          </ul>
        </Card>

        <Card class="overflow-hidden" data-test="overview-decisions">
          <div :class="head">
            <h2 :class="headTitle">{{ t('Последние решения') }}</h2>
            <Button type="button" variant="link" size="xs" :class="headLink" @click="emit('open-screen', 'wiki')">{{ t('Вики') }}</Button>
          </div>
          <ul v-if="overview.decisions.length" class="divide-y divide-border/60">
            <li v-for="d in overview.decisions" :key="d.id" class="px-4 py-2.5">
              <Button type="button" variant="link" size="xs" :class="rowTitle" @click="emit('open-page', d.id)"><span class="line-clamp-2 break-words">{{ d.title }}</span></Button>
              <p class="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                <span class="shrink-0 whitespace-nowrap">{{ when(d.at, now) }}</span>
                <template v-if="d.by">
                  <span aria-hidden="true">·</span>
                  <PersonAvatar :name="d.by" :kind="agentNames.has(d.by) ? 'agent' : 'person'" class="size-5 shrink-0 text-xs" aria-hidden="true" />
                  <span class="truncate">{{ d.by }}</span>
                </template>
              </p>
            </li>
          </ul>
          <p v-else class="px-4 py-4 text-sm text-muted-foreground"> {{ t('Решений пока нет. Запишите первое документом «Решение» в «О проекте» — оно появится здесь.') }} </p>
        </Card>
      </aside>

      <DevDeliveriesSection
        v-if="isExternalProject"
        class="min-w-0 xl:col-start-1"
        :project-id="projectId"
        :customer-id="detail?.code?.customerRecord?.id ?? null"
        :customer-name="detail?.code?.customerRecord?.title || detail?.code?.customer || null"
        @open-record="(id) => emit('open-record', id)"
      />

      <DevDecisionsSection
        class="min-w-0 xl:col-start-1"
        :project-id="projectId"
        @open-record="(id) => emit('open-record', id)"
        @open-page="(pageId) => emit('open-page', pageId)"
      />

      <MeetingOutcomesSection
        class="min-w-0 xl:col-start-1"
        :project-id="projectId"
        @open-record="(id) => emit('open-record', id)"
      />

      <DevProjectAbout
        v-if="detail" ref="about" class="min-w-0 xl:col-start-1" :detail="detail" :boards="boards" :actions="actions"
        :update-overdue="health?.updateOverdue !== false"
        @open-board="(id) => emit('open-board', id)" @open-project="(id) => emit('open-project', id)"
        @open-release="(bid) => emit('open-release', bid)" @open-version="(pid) => emit('open-version', pid)"
        @manage="(action) => emit('manage', action, projectId)" @saved="onAboutSaved" @updated="loadHealth"
      />
    </div>

    <MyWorkNewTask
      v-model:open="creating" :boards="projectBoards" :users="users" :last-board-id="newTaskBoard"
      @created="() => { emit('created'); void load(); }"
    />
  </div>
</template>
