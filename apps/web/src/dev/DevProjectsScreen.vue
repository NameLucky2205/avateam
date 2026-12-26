<script setup lang="ts">
// Экран «Проекты» верхнего уровня (GitLab #389): продукты сверху, под ними сводка всех
// проектов. По одной строке видно, какой проект отстаёт и почему.
//
// Прежний список с часами, токенами и карточкой рядом никуда не делся: это вид
// «Аналитика» (DevProjects.vue), его вставляет доска через слот.
import { computed, onMounted, ref, watch } from 'vue';
import { api, type Board } from '../api';
import type { OverviewProject, ProjectsOverview } from '../api/dev-projects';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { SegmentedControl, type SegmentedOption } from '@/components/ui/segmented-control';
import { Loader2, Search } from '@/components/icons';
import DevProductCard from './DevProductCard.vue';
import DevProjectAssign from './DevProjectAssign.vue';
import DevProjectRow, { type RowTarget } from './DevProjectRow.vue';
import type { ProjectActions } from './DevProjects.vue';
import DevSelect from './DevSelect.vue';
import DevTermHint from './DevTermHint.vue';
import { projectKey, toggleKey } from './board-prefs';
import { favProjects, setFavProjects } from './board-prefs-store';
import type { DevScreen } from './board-start';
import { PHONE_ROW } from './phone-row';
import type { ProductScope, ProductStrip } from './product-scope';
import type { SettingsSection } from './project-settings';
import {
  listFilters, matchesFilter, matchesSearch, overviewSections, overviewSubtitle, SORTS, type ProjectsFilter,
} from './projects-overview';
import { t, intlLocale } from '@/i18n';

const props = defineProps<{
  boards: readonly Board[];
  /** Общий отбор раздела по продукту: один на все экраны. */
  strip: ProductStrip;
  scope: ProductScope;
  scopeIds: ReadonlySet<number> | null;
  archived: number;
  projectActions: (projectId: number) => ProjectActions;
}>();
const emit = defineEmits<{
  (e: 'open', screen: DevScreen, projectId: number): void;
  (e: 'open-board', boardId: number, projectId: number): void;
  (e: 'open-settings', projectId: number, section: SettingsSection): void;
  (e: 'open-archive'): void;
  (e: 'create', what: 'project' | 'product'): void;
  (e: 'manage', action: keyof ProjectActions, projectId: number): void;
  (e: 'pick-scope', scope: ProductScope): void;
  (e: 'changed'): void;
}>();

type ViewMode = 'summary' | 'analytics';
const VIEW_KEY = 'avateam.dev.projects-view';
const view = ref<ViewMode>(localStorage.getItem(VIEW_KEY) === 'analytics' ? 'analytics' : 'summary');
/** Чью карточку открыть рядом в «Аналитике»; null — решает доска. */
const sideId = ref<number | null>(null);
function pickView(next: ViewMode): void {
  view.value = next;
  localStorage.setItem(VIEW_KEY, next);
  if (next === 'summary') { sideId.value = null; void load(); }
}

const data = ref<ProjectsOverview | null>(null);
const error = ref('');
const loading = ref(false);
let request = 0;
async function load(): Promise<void> {
  const current = ++request;
  loading.value = true;
  error.value = '';
  try {
    const result = await api.devProjects.overview();
    if (current === request) data.value = result;
  } catch (e) {
    if (current === request) error.value = e instanceof Error && e.message ? e.message : t('Не удалось загрузить проекты');
  } finally {
    if (current === request) loading.value = false;
  }
}
onMounted(() => { if (view.value === 'summary') void load(); });
// Доски перечитывают после создания, переименования и архива проекта: тогда меняется и список.
watch(() => props.boards.map((b) => `${b.id}${b.closedAt ? 'x' : ''}${b.projectId}${b.projectName}`).join(), () => { if (view.value === 'summary') void load(); });

const { filter, search, status, withFinished, sort } = listFilters;

const all = computed(() => data.value?.projects ?? []);
const favIds = computed(() => new Set(all.value.filter((p) => favProjects.value.includes(projectKey({ projectId: p.id, name: p.title }))).map((p) => p.id)));
const finishedCount = computed(() => all.value.filter((p) => p.finished).length);
const inScope = (p: OverviewProject): boolean => !props.scopeIds || props.scopeIds.has(p.id) || (typeof props.scope === 'number' && p.product?.id === props.scope);
/** Всё, что остаётся после общих отборов: от этого считаются числа на кнопках. */
const base = computed(() => all.value.filter((p) =>
  inScope(p) && (withFinished.value || status.value !== null || !p.finished) && (status.value === null || p.status === status.value)
  && matchesSearch(p, search.value.trim())));
const shown = computed(() => base.value.filter((p) => matchesFilter(p, filter.value, favIds.value)));
const products = computed(() => (data.value?.products ?? []).filter((p) => typeof props.scope !== 'number' || p.id === props.scope));
const sections = computed(() => overviewSections(all.value, shown.value, data.value?.products ?? [], sort.value));
const subtitle = computed(() => (data.value ? overviewSubtitle(data.value.products.length, all.value.filter((p) => !p.finished)) : ''));

const FILTERS: ReadonlyArray<{ key: ProjectsFilter; label: string }> = [
  { key: 'all', label: t('Все') }, { key: 'mine', label: t('Мои') }, { key: 'external', label: t('Внешние') },
  { key: 'unsorted', label: t('Без продукта') }, { key: 'fav', label: t('Избранные') },
];
const countOf = (key: ProjectsFilter): number => base.value.filter((p) => matchesFilter(p, key, favIds.value)).length;
const statuses = computed(() => {
  const names = [...new Set(all.value.map((p) => p.status).filter((s): s is string => !!s))].sort((a, b) => a.localeCompare(b, intlLocale()));
  return [{ value: null, label: t('Любой статус') }, ...names.map((name) => ({ value: name, label: name }))];
});
const scopes = computed<Array<{ value: ProductScope; label: string }>>(() => [
  { value: 'all', label: t('Все продукты') }, ...props.strip.products.map((p) => ({ value: p.id, label: p.name })),
  ...(props.strip.external ? [{ value: 'external' as const, label: t('Внешние проекты') }] : []),
  ...(props.strip.unsorted ? [{ value: 'unsorted' as const, label: t('Без продукта') }] : []),
]);
const narrowed = computed(() => filter.value !== 'all' || search.value.trim() !== '' || status.value !== null || props.scope !== 'all');
function reset(): void {
  filter.value = 'all';
  search.value = '';
  status.value = null;
  if (props.scope !== 'all') emit('pick-scope', 'all');
}

const assigning = ref<OverviewProject | null>(null);
function go(target: RowTarget, project: OverviewProject): void {
  if (target === 'assign') assigning.value = project;
  else if (target === 'side') { sideId.value = project.id; pickView('analytics'); }
  else if (target === 'team') emit('open-settings', project.id, 'team');
  else if (target === 'settings') emit('open-settings', project.id, 'about');
  else if (target === 'board') {
    if (project.sprint) emit('open-board', project.sprint.boardId, project.id);
    else emit('open', 'board', project.id);
  } else if (target === 'release') {
    if (project.release && project.product) emit('open-board', project.release.boardId, project.product.id);
    else emit('open', 'roadmap', project.product?.id ?? project.id);
  } else emit('open', target === 'intake' || target === 'backlog' ? target : 'overview', project.id);
}
function toggleFav(id: number): void {
  const title = all.value.find((p) => p.id === id)?.title ?? '';
  setFavProjects(toggleKey(favProjects.value, projectKey({ projectId: id, name: title })));
}
function onAssigned(): void { void load(); emit('changed'); }

const VIEW_OPTIONS: ReadonlyArray<SegmentedOption<ViewMode>> = [
  {
    value: 'summary',
    label: t('Сводка'),
    testId: 'view-summary',
    title: t('Продукты, спринты, релизы и состояние проектов'),
  },
  {
    value: 'analytics',
    label: t('Аналитика'),
    testId: 'view-analytics',
    title: t('Все проекты с задачами: люди, агенты, часы, токены, активность по неделям и карточка проекта рядом'),
  },
];
const pill = 'inline-flex h-7 cursor-pointer items-center rounded-full border px-2.5 text-[13px] transition-colors focus-visible:focus-ring';
const pillOn = 'border-primary/40 bg-primary/10 text-primary';
const pillOff = 'border-control bg-surface-card text-foreground hover:border-control-hover hover:bg-muted';
const COLUMNS = [t('Проект'), t('Команда'), t('Разбор'), t('Бэклог'), t('Спринт сейчас'), t('Доля в релизе'), t('Состояние'), ''];
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col gap-4" :class="view === 'summary' && 'overflow-y-auto overflow-x-hidden pb-6 max-md:px-1'" data-test="projects-screen">
    <header class="flex flex-wrap items-center gap-x-3 gap-y-2">
      <div class="min-w-0 grow basis-0">
        <div class="flex items-center gap-1.5">
          <h1 class="text-2xl font-semibold leading-8">{{ t('Проекты') }}</h1>
          <DevTermHint term="project" />
        </div>
        <p class="mt-0.5 min-h-5 text-[13px] text-muted-foreground" data-test="projects-subtitle">{{ subtitle }}</p>
      </div>
      <div class="flex items-center gap-x-3 max-sm:order-last max-sm:basis-full">
        <SegmentedControl
          :model-value="view"
          :options="VIEW_OPTIONS"
          mode="toggle"
          size="sm"
          :aria-label="t('Вид списка')"
          @update:model-value="pickView"
        />
        <Button type="button" variant="ghost" size="sm" data-test="open-archive" @click="emit('open-archive')">{{ t('Архив') }}<span v-if="archived" class="text-muted-foreground">{{ archived }}</span></Button>
        <Button type="button" variant="outline" size="sm" data-test="create-product" @click="emit('create', 'product')">{{ t('Новый продукт') }}</Button>
      </div>
      <Button type="button" variant="default" size="sm" data-test="create-project" @click="emit('create', 'project')">{{ t('Новый проект') }}</Button>
    </header>

    <slot v-if="view === 'analytics'" name="analytics" :open-id="sideId" />

    <template v-else>
      <p v-if="error" role="alert" class="flex flex-wrap items-center gap-2 rounded-card border border-status-danger-border bg-status-danger-bg px-4 py-3 text-sm text-status-danger-fg">
        {{ error }} <Button type="button" variant="link" size="xs" class="h-auto min-h-6 p-0 text-sm font-medium text-status-danger-fg underline" @click="load">{{ t('Повторить') }}</Button>
      </p>
      <div v-if="!data && loading" class="flex items-center gap-2 p-6 text-sm text-muted-foreground"><Loader2 class="size-4 animate-spin" /> {{ t('Собираем сводку проектов…') }}</div>

      <template v-if="data">
        <div v-if="products.length" class="grid shrink-0 gap-3 md:grid-cols-[repeat(auto-fit,minmax(22rem,1fr))]" data-test="products">
          <DevProductCard
            v-for="p in products" :key="p.id" :product="p" @open="(id) => emit('open', 'overview', id)" @open-code="(id) => emit('open', 'code', id)"
            @open-releases="(id) => emit('open', 'roadmap', id)" @open-board="(board, id) => emit('open-board', board, id)"
            @open-settings="(id, section) => emit('open-settings', id, section)"
          />
        </div>
        <Card v-else-if="!data.products.length && all.length" class="p-4 text-[13px] text-muted-foreground" data-test="no-products">
          <p class="text-sm font-medium text-foreground">{{ t('Продуктов пока нет') }}</p>
          <p class="mt-1">{{ t('Продукт — проект с отметкой «Сам продукт»: он выпускает релизы, а остальные проекты в него входят. Отметку ставят в настройках проекта, в разделе «Основное»; у продукта должен быть ответственный.') }}</p>
        </Card>

        <div class="flex flex-wrap items-center gap-2">
          <div role="group" :aria-label="t('Какие проекты показать')" class="flex min-w-0 flex-wrap gap-2 max-md:w-full" :class="PHONE_ROW">
            <Button
              v-for="f in FILTERS"
              :key="f.key"
              type="button"
              variant="outline"
              size="xs"
              :selected="filter === f.key"
              :aria-pressed="filter === f.key"
              :data-test="`filter-${f.key}`"
              class="h-7 gap-0 rounded-full px-2.5 text-[13px] font-normal shadow-none motion-safe:active:translate-y-0"
              @click="filter = f.key"
            >{{ f.label }}<span class="tabular-nums">&nbsp;· {{ countOf(f.key) }}</span></Button>
          </div>
          <div class="flex min-w-0 grow flex-wrap items-center justify-end gap-2 max-md:w-full max-md:justify-start">
            <label class="relative w-full md:w-52">
              <Search class="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <input
                v-model="search" type="search" :placeholder="t('Найти проект')" :aria-label="t('Найти проект')" data-test="projects-search"
                class="h-7 w-full rounded-full border border-control bg-surface-card pl-8 pr-3 text-[13px] hover:border-control-hover focus-visible:focus-ring max-md:h-9"
              />
            </label>
            <div class="flex min-w-0 flex-wrap items-center gap-2 max-md:w-full" :class="PHONE_ROW">
              <DevSelect v-if="scopes.length > 2" :options="scopes" :model-value="scope" :aria-label="t('Продукт')" :class="[pill, 'w-auto max-w-48 gap-1', scope === 'all' ? pillOff : pillOn]" @update:model-value="(v) => emit('pick-scope', v ?? 'all')" />
              <DevSelect v-if="statuses.length > 2" v-model="status" :options="statuses" :aria-label="t('Статус проекта')" :class="[pill, 'w-auto max-w-48 gap-1', status === null ? pillOff : pillOn]" />
              <DevSelect v-model="sort" :options="SORTS.map((s) => ({ ...s, label: t(s.label) }))" :aria-label="t('Порядок строк')" :class="[pill, 'w-auto gap-1', pillOff]" data-test="projects-sort" />
              <label v-if="finishedCount" class="flex cursor-pointer items-center gap-1.5 text-[13px] text-muted-foreground">
                <Checkbox :model-value="withFinished" data-test="with-finished" @update:model-value="withFinished = $event === true" /> {{ t('с завершёнными (') }}{{ finishedCount }})
              </label>
            </div>
          </div>
        </div>

        <Card v-if="sections.length" class="@container shrink-0 overflow-hidden" data-test="projects-table">
          <div
            class="[--cols:minmax(0,1fr)_4rem_3.5rem_3.5rem_8.5rem_8.5rem_8.5rem_7.5rem] @7xl:[--cols:minmax(0,1fr)_5rem_4rem_4rem_12.5rem_12.5rem_10rem_7.5rem]"
          >
            <div class="hidden grid-cols-(--cols) gap-x-3 border-b border-border-card bg-muted/60 px-4 py-2.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground @5xl:grid" aria-hidden="true">
              <span v-for="c in COLUMNS" :key="c" class="truncate">{{ c }}</span>
            </div>
            <section v-for="s in sections" :key="s.key" :aria-label="s.title ?? t('Проекты продуктов')" :data-test="`section-${s.key}`">
              <h2 v-if="s.title" class="border-y border-border-card bg-muted/60 px-4 py-2.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{{ s.title }}</h2>
              <ul>
                <DevProjectRow
                  v-for="row in s.rows" :key="row.project.id" :row="row" :fav="favIds.has(row.project.id)" :actions="projectActions(row.project.id)" :indent="sort === 'tree'"
                  @go="go" @manage="(action, id) => emit('manage', action, id)" @toggle-fav="toggleFav"
                />
              </ul>
            </section>
          </div>
        </Card>
        <Card v-else class="flex flex-col items-center gap-2 p-10 text-center" data-test="projects-empty">
          <template v-if="narrowed">
            <p class="font-medium">{{ t('Под отбор ничего не подошло') }}</p>
            <Button type="button" variant="outline" size="sm" @click="reset">{{ t('Показать все проекты') }}</Button>
          </template>
          <template v-else>
            <p class="font-medium">{{ t('Проектов разработки пока нет') }}</p>
            <p class="max-w-md text-sm text-muted-foreground">{{ t('Заведите первый: у него сразу появится доска, а потом — бэклог, спринты и релизы.') }}</p>
            <Button type="button" variant="default" size="sm" @click="emit('create', 'project')">{{ t('Новый проект') }}</Button>
          </template>
        </Card>
        <p class="text-[13px] text-muted-foreground">{{ t('Нажатие на проект открывает его обзор, на число — нужный экран. Проекты без досок и люди, часы, токены — в виде «Аналитика».') }}</p>
      </template>
    </template>

    <DevProjectAssign
      :project="assigning" :products="data?.products ?? []" @close="assigning = null" @saved="onAssigned"
      @open-settings="(id) => { assigning = null; emit('open-settings', id, 'code'); }"
    />
  </div>
</template>
