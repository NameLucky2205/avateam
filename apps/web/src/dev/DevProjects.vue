<script setup lang="ts">
// Проекты: сколько работы, кто её делает и во что она обходится.
//
// Вопрос, на который отвечает экран, звучит так: «что происходит в проекте и
// чьими руками». Поэтому рядом с числом задач стоят две колонки — люди и
// агенты, — а не общий итог: смысл цифры в том, что за ней разные исполнители
// с разной ценой часа.
//
// Слева список проектов со спарклайном активности, справа — разбор выбранного:
// динамика по неделям и вклад каждого исполнителя.
import { computed, defineAsyncComponent, onMounted, ref, watch } from 'vue';
import {
  api,
  type Board,
  type ProjectAnalyticsRow,
  type ProjectAnalyticsDetail,
  type ProjectAnalyticsWeek,
  type ProjectHealthSummaryItem,
} from '../api';
import { Loader2, Bot, User, AlertTriangle } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import DevProjectLogo from './DevProjectLogo.vue';
import { recordPath } from '../records/record-link';
import { compactDayWithYear, dayWithYear } from './dev-dates';
import { projectStatusOptions, projectsForStatus, projectsInScope, finishedProjectCount, performersEmptyText, projectsEmptyText, unsortedTitle } from './project-list';
import { healthOption } from './project-health';
import DevExportMenu from './DevExportMenu.vue';
import ProjectDocuments from './ProjectDocuments.vue';
import DevProjectBoards from './DevProjectBoards.vue';
import DevProjectCode from './DevProjectCode.vue';
import { codeModeBadge, projectFamily, projectKindLabel } from './project-code';
import DevProjectHeader from './DevProjectHeader.vue';
import type { ProjectKind } from '../api/boards';
import DevProjectUpdatesPanel from './DevProjectUpdatesPanel.vue';
import DevProjectHistoryPanel from './DevProjectHistoryPanel.vue';
import DevSelect from './DevSelect.vue';
import { t as tr } from '@/i18n';
const DevIncidentsSection = defineAsyncComponent(() => import('./DevIncidentsSection.vue'));
const DevWiki = defineAsyncComponent(() => import('./DevWiki.vue'));

const props = defineProps<{
  boards?: readonly Board[];
  /** Проект, чью карточку открыть сразу: переход из списка проектов на доске. */
  openProjectId?: number | null;
  /** Что с проектом вправе сделать смотрящий; решает доска — у неё права и сами действия. */
  projectActions?: (projectId: number) => ProjectActions;
  /** Проекты выбранного продукта; null или нет — все проекты. */
  projectIds?: ReadonlySet<number> | null;
  /**
   * Экран одного проекта (GitLab #387): та же карточка во всю ширину, без
   * списка. «Код и выкладка» — свой экран (DevCodeView), поэтому вкладки «Код» тут нет.
   */
  single?: 'overview';
}>();
const emit = defineEmits<{
  (e: 'open-board', boardId: number, projectId: number): void;
  /** Войти в проект: открыть его экраны. */
  (e: 'open-project', projectId: number): void;
  (e: 'open-release', boardId: number): void;
  (e: 'open-version', productId: number | null): void;
  /** Название загруженного проекта: у проекта без досок его больше неоткуда взять. */
  (e: 'project-named', projectId: number, name: string): void;
  (e: 'manage', action: keyof ProjectActions, projectId: number): void;
  (e: 'changed'): void;
}>();

/** Управление проектом из карточки: те же действия, что в меню проекта на доске. */
export interface ProjectActions { visibility: boolean; rename: boolean; archive: boolean; remove?: boolean }

const WEEK_CHOICES = [6, 12, 26] as const;

/** Пустые «Люди/Агенты» — не поломка: объясняем, откуда прочерк (GitLab #168). */
const EMPTY_SIDE_TITLE = tr('Пусто: нет закрытых задач с таким исполнителем и записанных часов. ')
  + tr('У задач, перенесённых из Planfix и Weeek, исполнители — не сотрудники Team ERP, поэтому их закрытие сюда не попадает.');

const rows = ref<ProjectAnalyticsRow[]>([]);
const healthItems = ref<ProjectHealthSummaryItem[]>([]);
const detail = ref<ProjectAnalyticsDetail | null>(null);
const picked = ref<number | null>(null);
/** Название родительского проекта строки; null — верхний уровень или родитель не виден. */
function parentName(r: { parentId?: number | null }): string | null {
  if (r.parentId == null) return null;
  return rows.value.find((p) => p.projectId === r.parentId)?.name ?? null;
}
function childCount(projectId: number): number {
  return rows.value.filter((p) => p.parentId === projectId).length;
}

/** Тип проекта строки; старый сервер шлёт только галочку «Продукт» — она значила «внутренний». */
function rowKind(r: { kind?: ProjectKind | null; isProduct?: boolean }): ProjectKind | null {
  return r.kind ?? (r.isProduct ? 'internal' : null);
}

const allTabs = [
  ['overview', tr('Обзор')],
  ['boards', tr('Доски и спринты')],
  ['code', tr('Код')],
  ['wiki', tr('Вики')],
  ['team', tr('Команда')],
  ['updates', tr('Апдейты')],
  ['incidents', tr('Сбои')],
  ['history', tr('История и план')],
] as const;
type DetailTab = typeof allTabs[number][0];
const tabs = props.single ? allTabs.filter(([key]) => key !== 'code') : allTabs;
const detailTab = ref<DetailTab>(props.single ?? 'overview');
const projectRoles = new Map([
  ['assignee', tr('Ответственный')], ['participant', tr('Участник')], ['auditor', tr('Наблюдатель')],
]);

function openIncidentRecord(id: number): void {
  window.open(recordPath(id), '_blank', 'noopener,noreferrer');
}

function navigateTabs(event: KeyboardEvent): void {
  const index = tabs.findIndex(([key]) => key === detailTab.value);
  const position = new Map([
    ['ArrowRight', (index + 1) % tabs.length], ['ArrowLeft', (index + tabs.length - 1) % tabs.length],
    ['Home', 0], ['End', tabs.length - 1],
  ]).get(event.key);
  if (position == null) return;
  event.preventDefault();
  detailTab.value = tabs[position]![0];
  (event.currentTarget as HTMLButtonElement).parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[position]?.focus();
}

const weeks = ref<number>(12);
const loading = ref(false);
const loadingDetail = ref(false);
const error = ref('');
/** Показывать ли проекты без открытых задач: обычно это архив, он мешает. */
const withClosed = ref(false);
const filterStatus = ref<string | null>('');
const scopedRows = computed<ProjectAnalyticsRow[]>(() => projectsInScope(rows.value, props.projectIds));
const projectStatuses = computed(() => projectStatusOptions(scopedRows.value));
const statusSelectOptions = computed<Array<{ value: string | null; label: string }>>(() => [
  { value: '', label: tr('Все статусы') },
  ...projectStatuses.value.map((s) => ({ value: s.key, label: s.label })),
]);
watch(projectStatuses, (statuses) => {
  if (filterStatus.value !== '' && !statuses.some((s) => s.key === filterStatus.value)) {
    filterStatus.value = '';
  }
});

const healthByProject = computed<Map<number, ProjectHealthSummaryItem>>(() =>
  new Map(healthItems.value.map((item) => [item.projectId, item])));

function projectHealth(projectId: number): ProjectHealthSummaryItem | undefined {
  return healthByProject.value.get(projectId);
}

function openProjectTab(projectId: number, tab: DetailTab): void {
  picked.value = projectId;
  detailTab.value = tab;
}

/** По чему сортировать список. Аналитику читают с разными вопросами. */
type SortKey = 'open' | 'total' | 'overdue' | 'people' | 'agents' | 'tokens' | 'activity';
const sort = ref<SortKey>('open');

const SORT_VALUE: Record<SortKey, (r: ProjectAnalyticsRow) => number> = {
  open: (r) => r.tasks.open,
  total: (r) => r.tasks.total,
  overdue: (r) => r.tasks.overdue,
  people: (r) => r.people.minutes * 1000 + r.people.closed,
  agents: (r) => r.agents.minutes * 1000 + r.agents.closed,
  tokens: (r) => r.tokensIn + r.tokensOut + r.tokensCached,
  activity: (r) => r.activity.reduce((s, n) => s + n, 0),
};

const visible = computed<ProjectAnalyticsRow[]>(() => {
  const list = projectsForStatus(scopedRows.value, filterStatus.value, withClosed.value);
  const value = SORT_VALUE[sort.value];
  // Копия: sort правит массив на месте, а rows — источник для других вычислений.
  return [...list].sort((a, b) => value(b) - value(a) || b.tasks.total - a.tasks.total);
});

/** Сколько проектов добавит «с завершёнными» — чтобы переключатель не щёлкал впустую молча (GitLab #140, #665). */
const finishedCount = computed<number>(() => finishedProjectCount(scopedRows.value));
/** Пустой список: «проектов не видно вовсе» и «только завершённые» — разные ответы. */
const emptyText = computed<string | null>(() => filterStatus.value !== '' && !visible.value.length
  ? tr('Проектов с этим статусом нет. Выберите другой статус или покажите все.')
  : projectsEmptyText(scopedRows.value, withClosed.value, visible.value.length));

/** Максимум активности по всем проектам — общая высота спарклайнов. */
const activityMax = computed<number>(() =>
  Math.max(1, ...visible.value.flatMap((r) => r.activity)));

const totals = computed(() => {
  const t = { tasks: 0, open: 0, overdue: 0, peopleMin: 0, agentMin: 0, tokens: 0 };
  for (const r of visible.value) {
    t.tasks += r.tasks.total; t.open += r.tasks.open; t.overdue += r.tasks.overdue;
    t.peopleMin += r.people.minutes; t.agentMin += r.agents.minutes;
    t.tokens += r.tokensIn + r.tokensOut + r.tokensCached;
  }
  return t;
});

/** Часы из минут: «482 мин» читается хуже, чем «8 ч». */
function hours(minutes: number): string {
  if (minutes <= 0) return '—';
  if (minutes < 60) return tr('{v0} мин', { v0: minutes });
  return tr('{v0} ч', { v0: (minutes / 60).toFixed(minutes < 600 ? 1 : 0) });
}

/** Токены: миллионы и тысячи, иначе колонка превращается в частокол цифр. */
function tokens(n: number): string {
  if (n <= 0) return '—';
  if (n >= 1_000_000) return tr('{v0} млн', { v0: (n / 1_000_000).toFixed(1) });
  if (n >= 1_000) return tr('{v0} тыс', { v0: Math.round(n / 1_000) });
  return String(n);
}

/**
 * Подпись столбика недели — с годом.
 *
 * Было «29.12», «05.01»: на 26 неделях ряд переходит через Новый год, и
 * понять, какой декабрь, было нельзя (аудит QA 16.10.2026, M10). Столбик узкий,
 * поэтому год двузначный; полная дата — во всплывающей подсказке.
 */
function weekLabel(week: string): string {
  return compactDayWithYear(week);
}

let healthRequest = 0;
async function loadHealthSummary(): Promise<void> {
  if (!api.devProjectUpdates?.healthSummary) return;
  const request = ++healthRequest;
  try {
    const res = await api.devProjectUpdates.healthSummary();
    if (request === healthRequest) healthItems.value = res.items;
  } catch {
    // Сводка апдейтов дополняет таблицу — сбой не должен скрывать аналитику
    // или оставлять устаревшие/ложные отметки «Нужен апдейт» (#666).
    if (request === healthRequest) healthItems.value = [];
  }
}

async function load(): Promise<void> {
  loading.value = true;
  error.value = '';
  try {
    const [analytics] = await Promise.all([
      api.boards.projectAnalytics(weeks.value),
      loadHealthSummary(),
    ]);
    rows.value = analytics;
    if (filterStatus.value !== '' && !projectStatuses.value.some(s => s.key === filterStatus.value)) filterStatus.value = '';
  } catch (e) {
    error.value = e instanceof Error ? e.message : tr('Не удалось загрузить аналитику');
  } finally {
    loading.value = false;
  }
}

// Просроченный ответ не должен вернуть форму документа предыдущего проекта.
let detailRequest = 0;
async function loadDetail(id: number): Promise<void> {
  const request = ++detailRequest;
  if (detail.value?.projectId !== id) detail.value = null;
  loadingDetail.value = true;
  try {
    const result = await api.boards.projectDetail(id, weeks.value);
    if (request !== detailRequest) return;
    detail.value = result.projectId === id ? result : null;
    if (detail.value) emit('project-named', id, detail.value.name);
  } catch {
    if (request === detailRequest) detail.value = null;
  } finally {
    if (request === detailRequest) loadingDetail.value = false;
  }
}

/** После правки настроек проекта обновляем и список, и открытую карточку: шапка читает её данные. */
async function reloadAfterSettings(): Promise<void> {
  const id = detail.value?.projectId;
  await Promise.all([load(), id == null ? Promise.resolve() : loadDetail(id)]);
}
function onSettingsSaved(): void {
  void reloadAfterSettings();
  emit('changed');
}

/** Проект и всё, что в него вложено, с общим итогом; null — вложенных нет, показывать нечего. */
const family = computed(() => {
  const id = detail.value?.projectId;
  return id == null ? null : projectFamily(id, rows.value);
});

const actions = computed<ProjectActions | null>(() => {
  const id = detail.value?.projectId;
  return id == null || !props.projectActions ? null : props.projectActions(id);
});
// Проект переименовали или убрали в архив на доске — список и карточка не должны показывать старое.
watch(() => (props.boards ?? []).map((b) => `${b.projectId}:${b.projectName}:${b.closedAt ?? ''}`).join('|'), (now, before) => {
  if (before !== undefined && now !== before) void reloadAfterSettings();
});

onMounted(load);
watch(visible, (list) => {
  // Пришли за конкретным проектом — открываем его, а не первый в списке.
  const wanted = props.openProjectId;
  // Проекта может не быть в списке: в нём ещё нет задач или он завершён. Раньше вместо него
  // открывался первый в списке — человек правил карточку чужого проекта.
  if (wanted != null && wanted !== openedFromOutside) {
    openedFromOutside = wanted;
    picked.value = wanted;
    return;
  }
  if (picked.value != null && picked.value === openedFromOutside) return;
  if (!list.some(r => r.projectId === picked.value)) picked.value = list[0]?.projectId ?? null;
});
/** Какой проект уже открыт по просьбе снаружи: дальше выбор в списке — за человеком. */
let openedFromOutside: number | null = null;
watch(() => props.openProjectId, (id) => {
  if (id == null) return;
  openedFromOutside = id;
  picked.value = id;
});
watch(picked, (id) => {
  if (id != null) void loadDetail(id);
  else {
    detailRequest++;
    detail.value = null;
    loadingDetail.value = false;
  }
});
watch(weeks, async () => { await load(); if (picked.value != null) await loadDetail(picked.value); });

/** Высота столбика недели в процентах от самой высокой недели этого проекта. */
function barHeight(w: ProjectAnalyticsWeek, key: 'created' | 'closed'): string {
  const max = Math.max(1, ...(detail.value?.weeks ?? []).map((x) => Math.max(x.created, x.closed)));
  return `${Math.round((w[key] / max) * 100)}%`;
}
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden lg:flex-row">
    <!-- Список проектов -->
    <div v-if="!single" class="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-card border border-border bg-card">
      <div class="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
        <span class="text-sm font-medium">{{ tr('Проекты') }}</span>
        <span class="text-xs text-muted-foreground">
          {{ visible.length }} {{ tr('· задач') }} {{ totals.tasks }}{{ tr(', открытых') }} {{ totals.open }}
        </span>
        <DevSelect
          v-model="filterStatus"
          :options="statusSelectOptions"
          :aria-label="tr('Статус проекта')"
          data-test="projects-status-filter"
          class="h-7 w-auto max-w-44 border-control bg-background px-2 text-xs shadow-none"
        />
        <div class="ml-auto flex flex-wrap items-center gap-1">
          <Button
            v-for="w in WEEK_CHOICES" :key="w" type="button" variant="ghost" size="xs" :selected="weeks === w" :aria-pressed="weeks === w"
            class="h-auto min-h-6 rounded px-2 py-1 text-xs motion-safe:active:translate-y-0"
            :class="weeks === w ? 'font-medium' : 'font-normal text-muted-foreground hover:text-foreground'"
            @click="weeks = w"
          >{{ w }} {{ tr('нед.') }}</Button>
          <!-- Число рядом с переключателем: сколько проектов он добавит. При
               нуле видно заранее, что список не изменится (GitLab #140). -->
          <label
            v-if="filterStatus === ''"
            class="ml-2 flex cursor-pointer items-center gap-1 text-xs text-muted-foreground"
            :title="finishedCount === 0 ? tr('Проектов без открытых задач нет — список не изменится') : tr('Добавит проектов без открытых задач: {v0}', { v0: finishedCount })"
          >
            <Checkbox :model-value="withClosed" @update:model-value="withClosed = $event === true" /> {{ tr('с завершёнными (') }}{{ finishedCount }})
          </label>
        </div>
      </div>

      <div v-if="loading" class="flex items-center gap-2 px-3 py-6 text-sm text-muted-foreground">
        <Loader2 class="size-4 animate-spin" /> {{ tr('Считаю по задачам, времени и расходу агентов…') }} </div>
      <p v-else-if="error" class="px-3 py-6 text-sm text-destructive">{{ error }}</p>
      <p v-else-if="emptyText" class="px-3 py-6 text-sm text-muted-foreground">
        {{ emptyText }}
      </p>

      <div v-else class="min-h-0 flex-1 overflow-auto">
        <table class="w-full text-sm">
          <thead class="sticky top-0 z-10 bg-card text-xs text-muted-foreground">
            <tr class="border-b border-border">
              <th class="px-3 py-2 text-left font-normal">{{ tr('Проект') }}</th>
              <th class="px-2 py-2 text-left font-normal" :title="tr('светофор последнего апдейта и еженедельный ритм')">{{ tr('Статус') }}</th>
              <!-- Заголовок = переключатель сортировки: аналитику читают с
                   разными вопросами, и «где больше всего просрочено» так же
                   законен, как «где больше открытых». -->
              <th
                v-for="c in ([
                  ['open', tr('Задачи'), tr('открытые / все')],
                  ['overdue', tr('Просроч.'), tr('открытые с прошедшим сроком; «не разобр.» — перенесённые из Planfix/Weeek без исполнителя, в число не входят')],
                  ['people', tr('Люди'), tr('закрыто задач, где исполнитель — сотрудник · записанные часы. Задача с человеком и агентом — в обеих колонках')],
                  ['agents', tr('Агенты'), tr('закрыто задач, где исполнитель — агент · записанные часы. Задача с человеком и агентом — в обеих колонках')],
                  ['tokens', tr('Токены'), tr('вход, выход и кэш вместе')],
                ] as const)"
                :key="c[0]"
                class="cursor-pointer px-2 py-2 text-right font-normal hover:text-foreground"
                :class="sort === c[0] ? 'text-foreground' : ''"
                :title="c[2]"
                role="button"
                tabindex="0"
                @keydown.enter.prevent="sort = c[0]"
                @keydown.space.prevent="sort = c[0]"
                @click="sort = c[0]"
              >{{ c[1] }}<span v-if="sort === c[0]">&nbsp;↓</span></th>
              <th
                class="cursor-pointer px-3 py-2 text-left font-normal hover:text-foreground"
                :class="sort === 'activity' ? 'text-foreground' : ''"
                :title="tr('события по неделям')"
                role="button"
                tabindex="0"
                @keydown.enter.prevent="sort = 'activity'"
                @keydown.space.prevent="sort = 'activity'"
                @click="sort = 'activity'"
              >{{ tr('Активность') }}<span v-if="sort === 'activity'">&nbsp;↓</span></th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="r in visible" :key="r.projectId"
              class="cursor-pointer border-b border-border/60 transition-colors hover:bg-row-hover"
              :class="picked === r.projectId ? 'bg-muted/70' : ''"
              tabindex="0"
              :aria-selected="picked === r.projectId"
              @keydown.enter.self.prevent="picked = r.projectId"
              @keydown.space.self.prevent="picked = r.projectId"
              @click="picked = r.projectId"
            >
              <td class="max-w-[220px] px-3 py-1.5">
                <div class="flex items-center gap-1.5">
                  <DevProjectLogo :name="r.name" :logo-url="r.logoUrl" variant="dot" />
                  <!-- Название входит в проект сразу, остальная строка — показывает карточку рядом. -->
                  <Button
                    type="button" variant="link" size="xs" data-test="project-row-open"
                    class="h-auto min-h-6 min-w-0 max-w-full justify-start p-0 text-left text-sm font-normal text-foreground hover:text-primary"
                    :title="tr('Открыть проект «{v0}»', { v0: r.name })" @click.stop="emit('open-project', r.projectId)"
                  ><span class="truncate">{{ r.name }}</span></Button>
                </div>
                <span v-if="r.status" class="pl-3.5 text-xs text-muted-foreground">{{ r.status }}</span>
                <span v-if="parentName(r)" data-test="project-parent-label" class="pl-3.5 text-xs text-muted-foreground"
                  :title="tr('Входит в проект «{v0}»', { v0: parentName(r) })">{{ tr('↳ в составе «') }}{{ parentName(r) }}»</span>
                <span v-if="childCount(r.projectId)" data-test="project-children-count" class="pl-3.5 text-xs text-muted-foreground"> {{ tr('вложенных проектов:') }} {{ childCount(r.projectId) }}
                </span>
                <span v-if="rowKind(r) || codeModeBadge(r.codeMode)" class="mt-0.5 flex flex-wrap items-center gap-1 pl-3.5">
                  <span v-if="rowKind(r)" data-test="project-kind-badge"
                    class="rounded border px-1.5 py-px text-xs font-medium"
                    :class="rowKind(r) === 'internal'
                      ? 'border-primary/40 bg-primary/10 text-primary'
                      : 'border-status-warning-border bg-status-warning-bg text-status-warning-fg'"
                  >{{ projectKindLabel(rowKind(r)) }}</span>
                  <span v-if="codeModeBadge(r.codeMode)" data-test="project-code-badge"
                    class="rounded border border-border/70 bg-muted/50 px-1.5 py-px text-xs text-muted-foreground">{{ codeModeBadge(r.codeMode) }}</span>
                </span>
                <span v-if="r.hasOwner === false" :title="tr('Нет активного ответственного среди сотрудников')"
                  class="mt-1 flex items-center gap-1 pl-3.5 text-xs text-status-warning-fg">
                  <AlertTriangle class="size-3 shrink-0" /> {{ tr('Нет активного ответственного') }} </span>
              </td>
              <td class="px-2 py-1.5">
                <div class="flex flex-wrap items-center gap-1">
                  <Button
                    v-if="healthOption(projectHealth(r.projectId)?.health)" type="button" variant="ghost" size="xs" data-test="project-row-health"
                    class="h-auto min-h-6 gap-1 rounded-full border px-2 py-0.5 text-xs font-medium hover:border-current/50 hover:bg-current/15 active:bg-current/20 motion-safe:active:translate-y-0"
                    :class="healthOption(projectHealth(r.projectId)?.health)?.pillClass"
                    :title="projectHealth(r.projectId)?.summary ?? ''" @click.stop="openProjectTab(r.projectId, 'updates')"
                  >
                    <span class="size-1.5 rounded-full" :class="healthOption(projectHealth(r.projectId)?.health)?.dotClass"></span>
                    {{ healthOption(projectHealth(r.projectId)?.health)?.label }}
                  </Button>
                  <Button
                    v-if="projectHealth(r.projectId)?.updateOverdue === true" type="button" variant="secondary" size="xs" data-test="project-row-overdue-update"
                    class="h-auto min-h-6 rounded-full bg-muted/60 px-2 py-0.5 text-xs font-normal text-muted-foreground hover:text-foreground motion-safe:active:translate-y-0"
                    :title="tr('С последнего апдейта прошло больше 7 дней (или его ещё не было)')" @click.stop="openProjectTab(r.projectId, 'updates')"
                  >{{ tr('Нужен апдейт') }}</Button>
                  <Button
                    v-if="(projectHealth(r.projectId)?.dueShiftsCount ?? 0) > 0" type="button" variant="ghost" size="xs" data-test="project-row-shifts-badge"
                    class="h-auto min-h-6 rounded bg-status-warning-bg px-2 py-0.5 text-xs font-normal tabular-nums text-status-warning-fg hover:bg-status-warning-bg/80 motion-safe:active:translate-y-0"
                    :title="tr('Переносов сроков проекта и вех: {v0}', { v0: projectHealth(r.projectId)?.dueShiftsCount })" @click.stop="openProjectTab(r.projectId, 'history')"
                  >{{ tr('сдвигов') }} {{ projectHealth(r.projectId)?.dueShiftsCount }}</Button>
                </div>
              </td>
              <td class="px-2 py-1.5 text-right tabular-nums">
                {{ r.tasks.open }}<span class="text-muted-foreground"> / {{ r.tasks.total }}</span>
              </td>
              <td class="px-2 py-1.5 text-right tabular-nums" :class="r.tasks.overdue ? 'text-destructive' : 'text-muted-foreground'">
                {{ r.tasks.overdue || '—' }}
                <!-- Не разобрано — рядом, не в «Просрочено» (GitLab #168). -->
                <span v-if="r.tasks.unsorted" class="ml-1 text-xs text-muted-foreground" :title="unsortedTitle(r.tasks)">
                  +{{ r.tasks.unsorted }} {{ tr('не разобр.') }} </span>
              </td>
              <!--
                Задачи и часы рядом: часы записывают не всегда (у перенесённых
                задач их нет вовсе), и колонка с одним прочерком читалась как
                «люди тут ничего не делали», хотя ими закрыты сотни задач.
              -->
              <td class="px-2 py-1.5 text-right tabular-nums" :title="tr('закрыто задач · записанные часы')">
                <span v-if="r.people.closed || r.people.minutes">
                  {{ r.people.closed || '—' }}
                  <span class="text-xs text-muted-foreground">· {{ hours(r.people.minutes) }}</span>
                </span>
                <span v-else class="text-muted-foreground" :title="EMPTY_SIDE_TITLE">—</span>
              </td>
              <td class="px-2 py-1.5 text-right tabular-nums" :title="tr('закрыто задач · записанные часы')">
                <span v-if="r.agents.closed || r.agents.minutes">
                  {{ r.agents.closed || '—' }}
                  <span class="text-xs text-muted-foreground">· {{ hours(r.agents.minutes) }}</span>
                </span>
                <span v-else class="text-muted-foreground" :title="EMPTY_SIDE_TITLE">—</span>
              </td>
              <td class="px-2 py-1.5 text-right tabular-nums text-muted-foreground">
                {{ tokens(r.tokensIn + r.tokensOut + r.tokensCached) }}
              </td>
              <td class="px-3 py-1.5">
                <!-- Спарклайн: шкала общая, поэтому проекты сравнимы между собой -->
                <div class="flex h-5 items-end gap-px" :title="tr('события по неделям: {v0}', { v0: r.activity.join(', ') })">
                  <span
                    v-for="(n, i) in r.activity" :key="i"
                    class="w-1 rounded-sm"
                    :class="n > 0 ? 'bg-primary/70' : 'bg-muted'"
                    :style="{ height: `${Math.max(8, Math.round((n / activityMax) * 100))}%` }"
                  ></span>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- Разбор выбранного проекта -->
    <div
      class="flex min-h-0 w-full flex-col overflow-hidden rounded-card border border-border bg-card"
      :class="single ? 'flex-1' : 'flex-[1.4] lg:w-[440px] lg:flex-none'"
    >
      <div v-if="(loadingDetail || (single && loading)) && !detail" class="flex items-center gap-2 px-3 py-6 text-sm text-muted-foreground">
        <Loader2 class="size-4 animate-spin" /> {{ tr('Собираю разбор…') }} </div>
      <p v-else-if="!detail && single" role="alert" class="px-3 py-6 text-sm text-muted-foreground">
        {{ error || tr('Проект не найден или у вас нет к нему доступа. Выберите другой в списке «Проект» наверху.') }}
      </p>
      <p v-else-if="!detail" class="px-3 py-6 text-sm text-muted-foreground"> {{ tr('Выберите проект в списке, чтобы увидеть его доски, документы, код и команду.') }} </p>
      <template v-else>
        <div class="border-b border-border px-3 py-2">
          <div class="flex items-center gap-2">
            <div class="min-w-0 flex-1 truncate text-sm font-medium" :title="detail.name">{{ detail.name }}</div>
            <span
              v-if="healthOption(projectHealth(detail.projectId)?.health)"
              class="inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium"
              :class="healthOption(projectHealth(detail.projectId)?.health)?.pillClass"
            >
              <span class="size-1.5 rounded-full" :class="healthOption(projectHealth(detail.projectId)?.health)?.dotClass"></span>
              {{ healthOption(projectHealth(detail.projectId)?.health)?.label }}
            </span>
            <DevExportMenu
              :label="tr('Выгрузить проект целиком')"
              :endpoint="`/api/dev/export/project/${detail.projectId}`"
              :fallback-name="tr('Проект {v0}', { v0: detail.name })"
            />
          </div>
          <DevProjectHeader
            class="mt-2"
            :project-id="detail.projectId" :name="detail.name" :code="detail.code" :projects="rows"
            @saved="onSettingsSaved"
          />
          <div class="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <Button
              v-if="!single" type="button" variant="outline" size="xs" data-test="project-enter"
              class="h-auto min-h-6 rounded-md px-2 py-0.5 text-xs shadow-none"
              :title="tr('Обзор, разбор, доски, вики и отчёты этого проекта')" @click="emit('open-project', detail.projectId)"
            >{{ tr('Открыть проект') }}</Button>
            <a :href="recordPath(detail.projectId)" target="_blank" rel="noopener noreferrer"
              class="inline-flex min-h-6 items-center font-medium text-primary hover:underline" :title="tr('Открыть карточку проекта в новой вкладке')"> {{ tr('Открыть карточку') }} </a>
            <template v-if="actions">
              <Button v-if="actions.visibility" type="button" variant="link" size="xs" data-test="project-manage-visibility"
                class="h-auto min-h-6 p-0 text-xs font-normal text-muted-foreground hover:text-foreground" @click="emit('manage', 'visibility', detail.projectId)">{{ tr('Видимость') }}</Button>
              <Button v-if="actions.rename" type="button" variant="link" size="xs" data-test="project-manage-rename"
                class="h-auto min-h-6 p-0 text-xs font-normal text-muted-foreground hover:text-foreground" @click="emit('manage', 'rename', detail.projectId)">{{ tr('Переименовать') }}</Button>
              <Button v-if="actions.archive" type="button" variant="link" size="xs" data-test="project-manage-archive"
                class="h-auto min-h-6 p-0 text-xs font-normal text-muted-foreground hover:text-destructive" :title="tr('Закрыть доски проекта и убрать его в архив; вернуть можно из раздела «Архив»')"
                @click="emit('manage', 'archive', detail.projectId)">{{ tr('В архив') }}</Button>
              <!-- Удалить можно только пустой проект: с задачами — только в архив. Проверяет и сервер. -->
              <Button v-if="actions.remove && detail.tasks.total === 0" type="button" variant="link" size="xs" data-test="project-manage-remove"
                class="h-auto min-h-6 p-0 text-xs font-normal text-muted-foreground hover:text-destructive" :title="tr('Проект без задач можно удалить: он уйдёт в Корзину на 30 дней')"
                @click="emit('manage', 'remove', detail.projectId)">{{ tr('Удалить') }}</Button>
            </template>
            <span>{{ tr('всего') }} {{ detail.tasks.total }}</span>
            <span>{{ tr('открыто') }} {{ detail.tasks.open }}</span>
            <span>{{ tr('закрыто') }} {{ detail.tasks.closed }}</span>
            <span v-if="detail.tasks.overdue" class="flex items-center gap-1 text-destructive">
              <AlertTriangle class="size-3" /> {{ tr('просрочено') }} {{ detail.tasks.overdue }}
            </span>
            <span v-if="detail.tasks.unsorted" :title="unsortedTitle(detail.tasks)"> {{ tr('не разобрано') }} {{ detail.tasks.unsorted }}
            </span>
          </div>

          <div
            class="mt-2 flex flex-wrap items-center gap-1 border-t border-border/60 pt-2"
            role="tablist"
            :aria-label="tr('Разделы проекта')"
            data-test="project-detail-tabs"
          >
            <Button
              v-for="tab in tabs" :key="tab[0]" type="button" variant="ghost" size="xs" role="tab"
              :selected="detailTab === tab[0]" :id="`project-${detail.projectId}-tab-${tab[0]}`" :tabindex="detailTab === tab[0] ? 0 : -1"
              :aria-controls="`project-${detail.projectId}-panel`" :aria-selected="detailTab === tab[0]" :data-test="`project-tab-${tab[0]}`"
              class="h-auto gap-1 rounded-md px-2.5 py-1 text-xs motion-safe:active:translate-y-0"
              :class="detailTab === tab[0] ? 'font-medium' : 'font-normal text-muted-foreground hover:text-foreground'"
              @keydown="navigateTabs" @click="detailTab = tab[0]"
            >
              {{ tab[1] }}
              <span
                v-if="tab[0] === 'updates' && projectHealth(detail.projectId)?.updateOverdue === true"
                class="inline-block size-1.5 rounded-full bg-status-warning-icon align-middle"
                :title="tr('Нужен еженедельный апдейт')"
              ></span>
            </Button>
          </div>
        </div>

        <div :id="`project-${detail.projectId}-panel`" role="tabpanel"
          :aria-labelledby="`project-${detail.projectId}-tab-${detailTab}`"
          class="min-h-0 flex-1 overflow-auto" tabindex="0">
          <DevProjectBoards
            v-if="detailTab === 'boards'" :key="detail.projectId"
            :project-id="detail.projectId" :boards="boards ?? []"
            @open-board="(boardId, projectId) => emit('open-board', boardId, projectId)"
          />
          <DevProjectCode
            v-else-if="detailTab === 'code'"
            :repositories="detail.repositories" :project-id="detail.projectId"
            :projects="rows"
            @saved="onSettingsSaved"
          />
          <div v-else-if="detailTab === 'wiki'" class="flex h-[640px] min-h-[440px] flex-col p-2" data-test="project-wiki-panel">
            <DevWiki
              :key="`project-wiki-${detail.projectId}`"
              :boards="[...(boards ?? [])]"
              :project-id="detail.projectId"
              :project-name="detail.name"
              :project-scoped="true"
              @open-record="openIncidentRecord"
              @open-release="(bid) => emit('open-release', bid)"
              @open-version="(pid) => emit('open-version', pid)"
            />
          </div>
          <DevProjectUpdatesPanel
            v-else-if="detailTab === 'updates'"
            :key="detail.projectId"
            :project-id="detail.projectId"
            @updated="loadHealthSummary"
          />
          <DevProjectHistoryPanel
            v-else-if="detailTab === 'history'"
            :key="detail.projectId"
            :project-id="detail.projectId"
          />
          <div v-else-if="detailTab === 'incidents'" class="p-3">
            <DevIncidentsSection
              :project-id="detail.projectId"
              @open-record="openIncidentRecord"
            />
          </div>
          <section v-else-if="detailTab === 'team'" class="space-y-2 p-3 text-xs">
            <h3 class="font-medium">{{ tr('Участники проекта') }}</h3>
            <p v-if="!detail.members?.length" class="text-muted-foreground">{{ tr('Нет доступных участников проекта.') }}</p>
            <ul v-else class="space-y-2">
              <li v-for="member in detail.members" :key="`${member.userId}-${member.role}`" class="flex items-center gap-2">
                <User class="size-3.5 shrink-0 text-muted-foreground" />
                <span class="min-w-0 flex-1 break-words">{{ member.name }}</span>
                <span class="text-muted-foreground">{{ projectRoles.get(member.role) ?? tr('Участник') }}</span>
              </li>
            </ul>
          </section>
          <template v-else>
            <ProjectDocuments :key="detail.projectId" :project-id="detail.projectId" :can-create="detail.canCreateDocument" />
            <!-- Динамика: создано против закрытого -->
            <div class="px-3 py-3">
              <div class="mb-2 flex items-center justify-between text-xs">
                <span class="font-medium">{{ tr('По неделям') }}</span>
                <span class="flex items-center gap-2 text-muted-foreground">
                  <span class="flex items-center gap-1"><span class="size-2 rounded-sm bg-primary/70"></span>{{ tr('создано') }}</span>
                  <span class="flex items-center gap-1"><span class="size-2 rounded-sm bg-status-success-icon"></span>{{ tr('закрыто') }}</span>
                </span>
              </div>
              <div class="flex h-24 items-end gap-1">
                <div
                  v-for="w in detail.weeks" :key="w.week"
                  class="flex min-w-0 flex-1 flex-col items-center gap-0.5"
                  :title="tr('Неделя с {v0}: создано {v1}, закрыто {v2}, {v3} мин, токенов {v4}', { v0: dayWithYear(w.week), v1: w.created, v2: w.closed, v3: w.minutes, v4: w.tokens })"
                >
                  <div class="flex h-20 w-full items-end justify-center gap-px">
                    <span class="w-1/2 rounded-t-sm bg-primary/70" :style="{ height: barHeight(w, 'created') }"></span>
                    <span class="w-1/2 rounded-t-sm bg-status-success-icon" :style="{ height: barHeight(w, 'closed') }"></span>
                  </div>
                  <span class="truncate text-xs text-muted-foreground">{{ weekLabel(w.week) }}</span>
                </div>
              </div>
              <p class="mt-2 text-xs text-muted-foreground"> {{ tr('Закрытие считается по переводу задачи в неактивный статус. У задач, перенесённых из старых систем, таких событий нет — они видны в «закрыто» сверху, но не в динамике.') }} </p>
            </div>

          </template>

          <!-- Состав продукта: сам проект и всё, что в него вложено, с общим итогом (GitLab #372). -->
          <section v-if="detailTab === 'overview' && family" data-test="project-family" class="border-t border-border px-3 py-3">
            <h3 class="mb-2 text-xs font-medium">{{ tr('Состав: проект и вложенные') }}</h3>
            <table class="w-full text-xs">
              <thead>
                <tr class="text-left text-xs text-muted-foreground">
                  <th class="py-1 font-normal">{{ tr('Проект') }}</th>
                  <th class="w-16 py-1 text-right font-normal">{{ tr('Открыто') }}</th>
                  <th class="w-16 py-1 text-right font-normal">{{ tr('Закрыто') }}</th>
                  <th class="w-20 py-1 text-right font-normal">{{ tr('Просрочено') }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="m in family.members" :key="m.projectId" data-test="project-family-row" class="border-t border-border/50">
                  <td class="py-1" :style="{ paddingLeft: `${Math.min(m.depth, 4) * 12}px` }">
                    <span v-if="m.projectId === detail.projectId" class="font-medium">{{ m.name }}</span>
                    <Button v-else type="button" variant="link" size="xs" class="h-auto min-h-6 max-w-full justify-start p-0 text-left text-xs font-normal whitespace-normal"
                      @click="single ? emit('open-project', m.projectId) : (picked = m.projectId)">{{ m.name }}</Button>
                  </td>
                  <td class="py-1 text-right tabular-nums">{{ m.tasks.open }}</td>
                  <td class="py-1 text-right tabular-nums">{{ m.tasks.closed }}</td>
                  <td class="py-1 text-right tabular-nums" :class="m.tasks.overdue ? 'text-destructive' : ''">{{ m.tasks.overdue }}</td>
                </tr>
              </tbody>
              <tfoot>
                <tr data-test="project-family-total" class="border-t border-border font-medium">
                  <td class="py-1">{{ tr('Всего вместе с вложенными') }}</td>
                  <td class="py-1 text-right tabular-nums">{{ family.total.open }}</td>
                  <td class="py-1 text-right tabular-nums">{{ family.total.closed }}</td>
                  <td class="py-1 text-right tabular-nums" :class="family.total.overdue ? 'text-destructive' : ''">{{ family.total.overdue }}</td>
                </tr>
              </tfoot>
            </table>
            <p class="mt-1 text-xs text-muted-foreground">{{ tr('Считаются проекты, которые вам видны. Счётчики выше — только по самому проекту.') }}</p>
          </section>

          <section v-if="detailTab === 'overview' || detailTab === 'team'" class="border-t border-border px-3 py-3">
            <h3 class="mb-2 text-xs font-medium">{{ tr('Исполнители задач') }}</h3>
            <p v-if="!detail.performers.length" class="text-xs text-muted-foreground">
              {{ performersEmptyText(detail.tasks) }}
            </p>
            <ul v-else class="space-y-1.5">
              <li v-for="p in detail.performers" :key="p.userId" class="flex items-center gap-2 text-xs">
                <component :is="p.isAgent ? Bot : User" class="size-3.5 shrink-0 text-muted-foreground" />
                <span class="min-w-0 flex-1 truncate" :title="p.login">{{ p.name }}</span>
                <span class="shrink-0 tabular-nums text-muted-foreground">{{ p.closed }}/{{ p.assigned }}</span>
                <span class="w-12 shrink-0 text-right tabular-nums">{{ hours(p.minutes) }}</span>
                <span class="w-14 shrink-0 text-right tabular-nums text-muted-foreground">
                  {{ tokens(p.tokensIn + p.tokensOut + p.tokensCached) }}
                </span>
              </li>
            </ul>
            <p class="mt-2 text-xs text-muted-foreground"> {{ tr('Справа показаны закрытые и назначенные задачи, время и токены. Если у задачи два исполнителя, она учитывается у обоих.') }} </p>
          </section>
        </div>
      </template>
    </div>
  </div>
</template>
