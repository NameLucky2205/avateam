<script setup lang="ts">
// Сворачиваемый левый рейл проектов и досок (GitLab #387 fix):
// возвращает 1-кликовый доступ к проектам и доскам слева с поиском,
// раскрытием досок любого проекта на месте и перетаскиванием карточек
// на доску другого проекта, сохраняя двухуровневую навигацию сверху.
import { computed, ref, watch } from 'vue';
import type { Board } from '../api';
import {
  Archive, ArrowLeft, CheckCircle2, ChevronDown, ChevronRight, FolderTree, GlassIcon,
  LayoutGrid, Lock, MoreHorizontal, PanelLeftClose, PanelLeftOpen, Pencil, Plus,
  RotateCcw, Search, Star, X,
} from '@/components/icons';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel,
  DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { openPromptDialog } from '@/lib/confirm-dialog';
import { avatarColor, boardBadge } from './board-avatars';
import DevProjectLogo from './DevProjectLogo.vue';
import { boardCountLabel } from './board-cards';
import {
  ARCHIVE_GROUP, groupDisplayName, NO_PROJECT, mayManageBoards, openBoardsOf, projectsUnderProducts, type BoardGroup,
} from './board-groups';
import {
  assignFolder, boardsInPersonalOrder, moveInOrder, projectKey,
  projectsByFolder, projectsInPersonalOrder, toggleKey,
} from './board-prefs';
import {
  boardOrder, collapsedFolders, favProjects, projectFolders, projectOrder,
  setCollapsedFolders, setFavProjects, setProjectFolders, setProjectOrder,
} from './board-prefs-store';
import { t as tr, intlLocale } from '@/i18n';

type RailBoard = Board & { short: string };
interface ArchiveGroup {
  name: string;
  boards: RailBoard[];
}

const props = defineProps<{
  open: boolean;
  width: number;
  activeGroup: string;
  activeBoardId: number | null;
  groups: readonly BoardGroup[];
  visibleGroups: readonly BoardGroup[];
  archiveGroups: readonly ArchiveGroup[];
  archivedCount: number;
  archiveBackGroup: string | null;
  scopeIds: ReadonlySet<number> | null;
  canCreateBoard: boolean;
  canManageGroup?: (groupName: string) => boolean;
  canSetVisibility?: (groupName: string) => boolean;
  dragCardId: number | null;
  shortDate: (iso: string) => string;
}>();

const emit = defineEmits<{
  (e: 'update:open', open: boolean): void;
  (e: 'select-board', boardId: number): void;
  (e: 'pick-project', projectId: number): void;
  (e: 'pick-loose'): void;
  (e: 'open-archive'): void;
  (e: 'leave-archive'): void;
  (e: 'unarchive', boardIds: number[]): void;
  (e: 'create-board'): void;
  (e: 'create-project'): void;
  (e: 'open-card', projectId: number): void;
  (e: 'visibility', groupName: string): void;
  (e: 'rename', groupName: string): void;
  (e: 'archive', groupName: string): void;
  (e: 'move-card-to-board', boardId: number): void;
  (e: 'drop-board', fromBoardId: number, targetBoardId: number, groupName: string): void;
  (e: 'archive-drop', groupName: string): void;
  (e: 'start-resize', event: PointerEvent): void;
  (e: 'resize-step', delta: number): void;
}>();

const query = ref('');
const expandedGroups = ref<Set<string>>(new Set());
const collapsedActive = ref<Set<string>>(new Set());

// Сменился активный проект — раскрываем его доски, чтобы не потерять контекст.
watch(() => props.activeGroup, (name) => {
  if (name && name !== ARCHIVE_GROUP && collapsedActive.value.has(name)) {
    const next = new Set(collapsedActive.value);
    next.delete(name);
    collapsedActive.value = next;
  }
});

// Закончили тащить карточку — снимаем подсветку целей.
watch(() => props.dragCardId, (id) => {
  if (id === null) {
    dragOverBoardId.value = null;
    dragOverProject.value = null;
  }
});

const dragProject = ref<string | null>(null);
const dragBoard = ref<{ id: number; group: string } | null>(null);
const dragOverBoardId = ref<number | null>(null);
const dragOverProject = ref<string | null>(null);
const archiveDropActive = ref(false);

function keyOfGroup(g: Pick<BoardGroup, 'name' | 'projectId'>): string {
  return projectKey({ name: g.name, projectId: g.projectId });
}

/** Однобуквенный бейдж (12px внутри 20×20px) без обрезки на узких квадратах. */
const railBadge = (name: string): string => boardBadge(name).slice(0, 1);

function compactRailDate(iso: string, omitYear = false): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return props.shortDate(iso).replace(/\s*г\.$/, '');
  return d.toLocaleDateString(intlLocale(), omitYear
    ? { day: '2-digit', month: 'short' }
    : { day: '2-digit', month: 'short', year: 'numeric' }).replace(/\s*г\.$/, '');
}

/** Компактный диапазон дат спринта в 1 строку без переносов в узком рейле. */
function sprintRange(b: Pick<Board, 'startsOn' | 'endsOn'>): string {
  if (!b.startsOn) return '';
  if (!b.endsOn) return compactRailDate(b.startsOn);
  const s = new Date(b.startsOn);
  const e = new Date(b.endsOn);
  const sameYear = !Number.isNaN(s.getTime()) && !Number.isNaN(e.getTime()) && s.getFullYear() === e.getFullYear();
  return `${compactRailDate(b.startsOn, sameYear)} — ${compactRailDate(b.endsOn, sameYear)}`;
}

function keyOfGroupName(name: string): string {
  const g = props.groups.find((x) => x.name === name);
  return projectKey({ name, projectId: g?.projectId ?? null });
}

function isFavProject(g: BoardGroup): boolean {
  return favProjects.value.includes(keyOfGroup(g));
}

function isArchivedGroup(g: BoardGroup): boolean {
  return g.boards.length > 0 && g.boards.every((b) => b.closedAt);
}

function orderedOpenBoards(g: BoardGroup): RailBoard[] {
  const open = openBoardsOf(g.boards);
  return boardsInPersonalOrder(open, boardOrder.value[keyOfGroup(g)] ?? []);
}

const trimmedQuery = computed(() => query.value.trim().toLowerCase());
const searching = computed(() => trimmedQuery.value.length > 0);

function matchingBoards(g: BoardGroup): RailBoard[] {
  const open = orderedOpenBoards(g);
  const q = trimmedQuery.value;
  if (!q) return open;
  if (g.name.toLowerCase().includes(q)) return open;
  return open.filter((b) => b.short.toLowerCase().includes(q));
}

function matchesQuery(g: BoardGroup): boolean {
  const q = trimmedQuery.value;
  if (!q) return true;
  return g.name.toLowerCase().includes(q) || openBoardsOf(g.boards).some((b) => b.short.toLowerCase().includes(q));
}

const favGroups = computed(() => props.visibleGroups.filter((g) => isFavProject(g) && matchesQuery(g)));
const restGroups = computed(() => props.visibleGroups.filter((g) =>
  !isFavProject(g)
  && (!props.scopeIds || (g.projectId != null && props.scopeIds.has(g.projectId)) || g.name === props.activeGroup)
  && matchesQuery(g),
));

const folderGroups = computed(() =>
  projectsByFolder(restGroups.value, projectFolders.value).map((f) => {
    const tree = projectsUnderProducts(f.projects);
    return {
      ...f,
      projects: tree.map((t) => t.group),
      depths: new Map(tree.map((t) => [t.group.name, t.depth])),
      headings: new Map(tree.flatMap((t) => (t.heading ? [[t.group.name, t.heading] as const] : []))),
    };
  }),
);

/** Есть ли активная группа среди видимых проектов; иначе — пустой новый проект без досок. */
const activeGroupInList = computed(() =>
  props.activeGroup !== ''
  && props.activeGroup !== ARCHIVE_GROUP
  && props.visibleGroups.some((g) => g.name === props.activeGroup),
);

/** Быстрые значки проектов для свёрнутой полосы (активный + избранные + первые). */
const railQuickGroups = computed<BoardGroup[]>(() => {
  const all = [...favGroups.value, ...restGroups.value];
  const active = all.find((g) => g.name === props.activeGroup);
  const ordered = active ? [active, ...all.filter((g) => g.name !== active.name)] : all;
  return ordered.slice(0, 8);
});

function isExpanded(name: string): boolean {
  if (searching.value) return true;
  if (name === props.activeGroup) return !collapsedActive.value.has(name);
  return expandedGroups.value.has(name);
}

function toggleGroupExpanded(name: string): void {
  if (name === props.activeGroup) {
    const next = new Set(collapsedActive.value);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    collapsedActive.value = next;
    return;
  }
  const next = new Set(expandedGroups.value);
  if (next.has(name)) next.delete(name);
  else next.add(name);
  expandedGroups.value = next;
}

function ensureExpanded(name: string): void {
  if (name === props.activeGroup) {
    if (!collapsedActive.value.has(name)) return;
    const next = new Set(collapsedActive.value);
    next.delete(name);
    collapsedActive.value = next;
    return;
  }
  if (expandedGroups.value.has(name)) return;
  const next = new Set(expandedGroups.value);
  next.add(name);
  expandedGroups.value = next;
}

function pickGroup(g: BoardGroup): void {
  ensureExpanded(g.name);
  if (g.projectId == null) emit('pick-loose');
  else emit('pick-project', g.projectId);
}

function toggleFav(g: BoardGroup): void {
  setFavProjects(toggleKey(favProjects.value, keyOfGroup(g)));
}

const existingFolders = computed(() =>
  [...new Set(Object.values(projectFolders.value).filter(Boolean))].sort((a, b) => a.localeCompare(b, intlLocale())),
);

async function askFolder(g: BoardGroup): Promise<void> {
  const hint = existingFolders.value.length ? tr('Уже есть: {v0}\n', { v0: existingFolders.value.join(', ') }) : '';
  const current = projectFolders.value[keyOfGroup(g)] ?? '';
  const name = await openPromptDialog({
    title: tr('Папка для «{v0}»', { v0: g.name }),
    message: tr('{v0}Укажите название папки. Пустая строка — вынуть из папки.', { v0: hint }),
    defaultValue: current,
    placeholder: tr('Название папки'),
    confirmLabel: tr('Сохранить'),
  });
  if (name == null) return;
  moveToFolder(g.name, name);
}

function isFolderCollapsed(name: string): boolean {
  return !searching.value && collapsedFolders.value.includes(name);
}

function toggleFolder(name: string): void {
  setCollapsedFolders(toggleKey(collapsedFolders.value, name));
}

function moveToFolder(groupName: string, folder: string): void {
  setProjectFolders(assignFolder(projectFolders.value, keyOfGroupName(groupName), folder));
}

function reorderProject(dragged: string, before: string): void {
  if (dragged === before) return;
  const visible = projectsInPersonalOrder(props.groups, projectOrder.value).map((g) => keyOfGroup(g));
  setProjectOrder(moveInOrder(projectOrder.value, keyOfGroupName(dragged), keyOfGroupName(before), visible));
}

function onProjectDragOver(g: BoardGroup): void {
  if (props.dragCardId !== null) {
    dragOverProject.value = g.name;
    ensureExpanded(g.name);
  }
}

function onProjectRowDrop(g: BoardGroup): void {
  dragOverProject.value = null;
  if (props.dragCardId !== null) {
    const first = orderedOpenBoards(g)[0];
    if (first && first.id !== props.activeBoardId) emit('move-card-to-board', first.id);
    return;
  }
  if (dragProject.value) {
    reorderProject(dragProject.value, g.name);
    dragProject.value = null;
  }
}

function onBoardDragStart(boardId: number, groupName: string): void {
  dragBoard.value = { id: boardId, group: groupName };
}

function onBoardDragOver(boardId: number): void {
  if (props.dragCardId !== null && boardId !== props.activeBoardId) {
    dragOverBoardId.value = boardId;
  }
}

function onBoardDrop(targetBoardId: number, groupName: string): void {
  dragOverBoardId.value = null;
  if (props.dragCardId !== null) {
    if (targetBoardId !== props.activeBoardId) emit('move-card-to-board', targetBoardId);
    return;
  }
  const from = dragBoard.value;
  dragBoard.value = null;
  if (from && from.group === groupName && from.id !== targetBoardId) {
    emit('drop-board', from.id, targetBoardId, groupName);
  }
}

function onArchiveDrop(): void {
  const name = dragProject.value;
  dragProject.value = null;
  archiveDropActive.value = false;
  if (name) emit('archive-drop', name);
}
</script>

<template>
  <!-- Свёрнутый рейл: 1 клик до раскрытия и авто-раскрытие при перетаскивании карточки к краю. -->
  <div
    v-if="!open"
    data-test="dev-sidebar-collapsed"
    class="hidden w-10 shrink-0 flex-col items-center gap-1.5 rounded-lg border border-border bg-muted/20 py-1.5 md:flex"
    @dragenter="dragCardId !== null ? emit('update:open', true) : undefined"
    @dragover.prevent="dragCardId !== null ? emit('update:open', true) : undefined"
  >
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      data-test="dev-sidebar-expand"
      class="rounded-md border-0 text-muted-foreground hover:bg-muted hover:text-foreground"
      :aria-label="tr('Развернуть список проектов и досок')"
      :title="tr('Развернуть список проектов и досок')"
      @click="emit('update:open', true)"
    >
      <PanelLeftOpen class="size-4" aria-hidden="true" />
    </Button>
    <span v-if="railQuickGroups.length" class="h-px w-5 bg-border/80" aria-hidden="true" />
    <div class="flex min-h-0 flex-1 flex-col items-center gap-1 overflow-y-auto px-1">
      <Button
        v-for="g in railQuickGroups"
        :key="`rail-${g.name}`"
        type="button"
        variant="ghost"
        size="icon-xs"
        class="shrink-0 rounded-md p-0 text-xs font-bold focus-visible:focus-ring-inset motion-safe:active:translate-y-0"
        :class="g.name === activeGroup
          ? 'border-primary bg-background shadow-sm hover:bg-background'
          : 'border-transparent opacity-80 hover:border-border hover:bg-transparent hover:opacity-100'"
        :title="g.name"
        :aria-label="tr('Открыть проект «{v0}»', { v0: g.name })"
        @click="pickGroup(g)"
      >
        <DevProjectLogo :name="g.name" :logo-url="g.logoUrl" variant="letter" />
      </Button>
    </div>
  </div>

  <!-- Раскрытый рейл проектов и досок; на < 768px рендерится как выезжающая панель поверх экрана, чтобы кнопка свернуть всегда оставалась на экране. -->
  <template v-else>
    <div
      data-test="dev-sidebar-backdrop"
      class="fixed inset-0 z-40 bg-background/60 backdrop-blur-[1px] md:hidden"
      aria-hidden="true"
      @click="emit('update:open', false)"
    />
    <aside
      data-test="dev-sidebar-rail"
      class="relative flex max-w-full shrink-0 flex-col overflow-hidden rounded-lg border border-border bg-muted/20 max-md:fixed max-md:inset-y-2 max-md:left-2 max-md:z-50 max-md:w-[min(20rem,calc(100vw-1rem))] max-md:bg-background max-md:shadow-lg md:w-[var(--rail-w)]"
      :style="{ '--rail-w': `${width}px` }"
    >
    <!-- Архив: строго по activeGroup === ARCHIVE_GROUP (никакого v-else — не-менеджеры на активных досках шапку архива не видят). -->
    <template v-if="activeGroup === ARCHIVE_GROUP">
      <div class="flex items-center gap-1 border-b border-border/60 px-2 py-1.5" data-test="dev-sidebar-archive-header">
        <Button
          v-if="archiveBackGroup !== null"
          type="button"
          variant="ghost"
          size="xs"
          class="h-7 shrink-0 gap-1 rounded-md border-0 px-1.5 py-0 text-xs font-normal text-muted-foreground hover:bg-muted hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5"
          :title="tr('Вернуться к доскам проекта «{v0}»', { v0: archiveBackGroup })"
          @click="emit('leave-archive')"
        >
          <ArrowLeft class="size-3.5" aria-hidden="true" /> {{ tr('Назад') }} </Button>
        <span class="min-w-0 flex-1 truncate text-right text-xs font-semibold uppercase tracking-wide text-muted-foreground"> {{ tr('Архив: закрытые доски') }} </span>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          data-test="dev-sidebar-collapse"
          class="size-7 shrink-0 rounded-md border-0 p-0 text-muted-foreground hover:bg-muted hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5"
          :aria-label="tr('Свернуть список проектов и досок')"
          :title="tr('Свернуть панель')"
          @click="emit('update:open', false)"
        >
          <PanelLeftClose class="size-3.5" aria-hidden="true" />
        </Button>
      </div>

      <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-2 pt-1">
        <div v-for="g in archiveGroups" :key="g.name">
          <div class="flex items-center gap-1 px-1 pb-0.5 pt-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            <span class="flex-1 truncate">{{ g.name }}</span>
            <Button
              v-if="mayManageBoards(g.boards)"
              type="button"
              variant="ghost"
              size="icon-xs"
              class="size-6 shrink-0 rounded border-0 p-0 text-muted-foreground hover:bg-muted hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5"
              :title="tr('Вернуть проект из архива')"
              :aria-label="tr('Вернуть проект «{v0}» из архива', { v0: g.name })"
              @click.stop="emit('unarchive', g.boards.map((b) => b.id))"
            >
              <RotateCcw class="size-3.5" aria-hidden="true" />
            </Button>
          </div>
          <div
            v-for="b in g.boards"
            :key="b.id"
            class="mb-1 flex items-start gap-1 rounded-md border px-2 py-1.5 transition-colors"
            :class="b.id === activeBoardId
              ? 'border-primary bg-background shadow-sm'
              : 'border-transparent hover:border-border hover:bg-background/60'"
          >
            <Button
              type="button"
              variant="ghost"
              size="sm"
              class="block h-auto min-w-0 flex-1 rounded border-0 p-0 text-left font-normal hover:bg-transparent active:bg-transparent focus-visible:focus-ring-inset motion-safe:active:translate-y-0 [&_svg:not(.v5b-glass-icon)]:size-3.5"
              @click="emit('select-board', b.id)"
            >
              <div class="flex items-center gap-2">
                <span
                  class="grid size-5 shrink-0 place-items-center rounded-md text-xs font-semibold leading-none text-white"
                  :style="{ backgroundColor: avatarColor(b.short) }"
                >{{ railBadge(b.short) }}</span>
                <span class="min-w-0 flex-1 truncate text-sm font-medium">{{ b.short }}</span>
                <CheckCircle2 class="size-3.5 shrink-0 text-status-success-fg" aria-hidden="true" />
              </div>
              <div class="mt-1 text-xs text-muted-foreground">{{ boardCountLabel(b) }}</div>
            </Button>
            <Button
              v-if="b.canManage !== false"
              type="button"
              variant="ghost"
              size="icon-xs"
              class="size-6 shrink-0 rounded border-0 p-0 text-muted-foreground hover:bg-muted hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5"
              :title="tr('Вернуть доску из архива')"
              :aria-label="tr('Вернуть доску из архива')"
              @click.stop="emit('unarchive', [b.id])"
            >
              <RotateCcw class="size-3.5" aria-hidden="true" />
            </Button>
          </div>
        </div>
        <p v-if="archiveGroups.length === 0" class="px-2 py-4 text-center text-xs text-muted-foreground"> {{ tr('Закрытых досок пока нет') }} </p>
      </div>
    </template>

    <!-- Рабочий список: поиск, проекты с раскрытием досок и перенос карточек между досками любых проектов. -->
    <template v-else>
      <div class="flex items-center gap-1 border-b border-border/60 p-1.5">
        <div class="relative min-w-0 flex-1">
          <Search class="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <input
            v-model="query"
            type="search"
            data-test="dev-sidebar-search"
            :aria-label="tr('Поиск проектов и досок')"
            :placeholder="tr('Проекты и доски…')"
            class="h-7 w-full rounded-md border border-control bg-background pl-7 pr-7 text-xs outline-none placeholder:text-muted-foreground focus:border-primary"
          />
          <Button
            v-if="query"
            type="button"
            variant="ghost"
            size="icon-xs"
            class="absolute right-0.5 top-1/2 size-6 -translate-y-1/2 rounded border-0 p-0 text-muted-foreground hover:bg-transparent hover:text-foreground active:bg-transparent motion-safe:active:-translate-y-1/2 [&_svg:not(.v5b-glass-icon)]:size-3.5"
            :aria-label="tr('Очистить поиск')"
            @click="query = ''"
          >
            <X class="size-3.5" aria-hidden="true" />
          </Button>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          data-test="dev-sidebar-new-project"
          class="shrink-0 rounded-md border-0 text-muted-foreground hover:bg-muted hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5"
          :title="tr('Новый проект')"
          :aria-label="tr('Новый проект')"
          @click="emit('create-project')"
        >
          <Plus class="size-3.5" aria-hidden="true" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          data-test="dev-sidebar-collapse"
          class="shrink-0 rounded-md border-0 text-muted-foreground hover:bg-muted hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5"
          :aria-label="tr('Свернуть список проектов и досок')"
          :title="tr('Свернуть панель')"
          @click="emit('update:open', false)"
        >
          <PanelLeftClose class="size-3.5" aria-hidden="true" />
        </Button>
      </div>

      <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain px-1.5 py-1.5">
        <!-- Избранные проекты -->
        <template v-if="favGroups.length > 0">
          <div class="flex items-center gap-1 px-1.5 pb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            <Star class="size-3 text-status-warning-icon" aria-hidden="true" />
            <span>{{ tr('Избранные') }}</span>
          </div>
          <div v-for="g in favGroups" :key="`fav-${g.name}`" class="mb-1">
            <div
              class="group/proj flex items-center gap-0.5 rounded-md transition-colors"
              :class="[
                g.name === activeGroup ? 'bg-muted/80 font-medium text-foreground' : 'text-muted-foreground hover:bg-muted/50 hover:text-foreground',
                dragOverProject === g.name ? 'bg-primary/10 ring-1 ring-primary/40' : '',
              ]"
              :data-test="`dev-sidebar-project-${g.projectId ?? 'none'}`"
              @dragenter="onProjectDragOver(g)"
              @dragover.prevent="onProjectDragOver(g)"
              @dragleave="dragOverProject === g.name ? (dragOverProject = null) : undefined"
              @drop.prevent="onProjectRowDrop(g)"
            >
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                class="size-7 shrink-0 rounded border-0 p-0 text-muted-foreground hover:bg-transparent hover:text-foreground active:bg-transparent motion-safe:active:translate-y-0 [&_svg:not(.v5b-glass-icon)]:size-3.5"
                :data-test="`dev-sidebar-toggle-${g.projectId ?? 'none'}`"
                :aria-expanded="isExpanded(g.name)"
                :aria-label="isExpanded(g.name) ? tr('Свернуть доски проекта «{v0}»', { v0: g.name }) : tr('Показать доски проекта «{v0}»', { v0: g.name })"
                @click="toggleGroupExpanded(g.name)"
              >
                <ChevronDown v-if="isExpanded(g.name)" class="size-3.5" aria-hidden="true" />
                <ChevronRight v-else class="size-3.5" aria-hidden="true" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                draggable="true"
                class="h-7 min-w-0 flex-1 justify-start gap-1.5 rounded border-0 py-0 pl-0 pr-1 text-left text-xs text-current hover:bg-transparent active:bg-transparent motion-safe:active:translate-y-0"
                :class="g.name === activeGroup ? 'font-medium' : 'font-normal'"
                @dragstart="dragProject = g.name"
                @dragend="dragProject = null; archiveDropActive = false"
                @click="pickGroup(g)"
              >
                <DevProjectLogo :name="g.name" :logo-url="g.logoUrl" variant="letter" fallback-class="rounded" img-class="rounded" />
                <span class="min-w-0 flex-1 truncate">{{ groupDisplayName(g.name) }}</span>
                <span
                  v-if="isArchivedGroup(g)"
                  class="shrink-0 rounded bg-muted px-1 text-xs uppercase tracking-wide text-muted-foreground"
                >{{ tr('архив') }}</span>
                <span v-else class="shrink-0 text-xs tabular-nums text-muted-foreground">{{ openBoardsOf(g.boards).length }}</span>
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger as-child>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    class="mr-0.5 size-7 shrink-0 rounded border-0 p-0 text-muted-foreground opacity-50 transition-opacity hover:bg-muted hover:text-foreground hover:opacity-100 group-hover/proj:opacity-100 motion-safe:active:translate-y-0 [&_svg:not(.v5b-glass-icon)]:size-3.5"
                    :title="tr('Действия с проектом «{v0}»', { v0: groupDisplayName(g.name) })"
                    :aria-label="tr('Действия с проектом «{v0}»', { v0: groupDisplayName(g.name) })"
                    @click.stop
                  >
                    <MoreHorizontal class="size-3.5" aria-hidden="true" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" class="w-52">
                  <DropdownMenuLabel class="truncate">{{ groupDisplayName(g.name) }}</DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem v-if="g.projectId != null" @click="emit('open-card', g.projectId)">
                    <LayoutGrid class="size-3.5" /> {{ tr('Карточка проекта') }} </DropdownMenuItem>
                  <DropdownMenuItem v-if="canSetVisibility?.(g.name)" @click="emit('visibility', g.name)">
                    <Lock class="size-3.5" /> {{ tr('Видимость проекта') }} </DropdownMenuItem>
                  <DropdownMenuItem v-if="g.name !== NO_PROJECT && canManageGroup?.(g.name)" @click="emit('rename', g.name)">
                    <Pencil class="size-3.5" /> {{ tr('Переименовать') }} </DropdownMenuItem>
                  <DropdownMenuItem @click="toggleFav(g)">
                    <Star class="size-3.5" /> {{ tr('Убрать из избранного') }} </DropdownMenuItem>
                  <DropdownMenuItem @click="askFolder(g)">
                    <FolderTree class="size-3.5" /> {{ projectFolders[keyOfGroup(g)] ? tr('Переложить в папку') : tr('В папку…') }}
                  </DropdownMenuItem>
                  <DropdownMenuItem v-if="projectFolders[keyOfGroup(g)]" @click="moveToFolder(g.name, '')"> {{ tr('Убрать из папки') }} </DropdownMenuItem>
                  <DropdownMenuSeparator v-if="canManageGroup?.(g.name) && !isArchivedGroup(g)" />
                  <DropdownMenuItem v-if="canManageGroup?.(g.name) && !isArchivedGroup(g)" class="text-destructive focus:text-destructive" @click="emit('archive', g.name)">
                    <Archive class="size-3.5" /> {{ tr('В архив') }} </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>

            <div v-if="isExpanded(g.name)" class="mt-0.5 space-y-0.5 pl-4">
              <Button
                v-for="b in matchingBoards(g)"
                :key="b.id"
                type="button"
                variant="ghost"
                size="sm"
                draggable="true"
                :data-test="`dev-sidebar-board-${b.id}`"
                class="block h-auto w-full rounded-md px-2 py-1.5 text-left font-normal transition-colors focus-visible:focus-ring-inset motion-safe:active:translate-y-0"
                :class="[
                  b.id === activeBoardId
                    ? 'border-primary bg-background shadow-sm hover:bg-background'
                    : 'border-transparent hover:border-border hover:bg-background/60',
                  dragBoard?.id === b.id ? 'opacity-50' : '',
                  dragOverBoardId === b.id ? 'border-primary bg-primary/10 ring-1 ring-primary/40' : '',
                ]"
                @dragstart="onBoardDragStart(b.id, g.name)"
                @dragend="dragBoard = null; dragOverBoardId = null"
                @dragover.prevent="onBoardDragOver(b.id)"
                @dragleave="dragOverBoardId === b.id ? (dragOverBoardId = null) : undefined"
                @drop.prevent="onBoardDrop(b.id, g.name)"
                @click="emit('select-board', b.id)"
              >
                <div class="flex items-center gap-1.5">
                  <span
                    class="grid size-5 shrink-0 place-items-center rounded text-xs font-semibold leading-none text-white"
                    :style="{ backgroundColor: avatarColor(b.short) }"
                  >{{ railBadge(b.short) }}</span>
                  <span class="min-w-0 flex-1 truncate text-xs font-medium text-foreground">{{ b.short }}</span>
                </div>
                <div class="mt-0.5 flex min-w-0 items-center gap-1.5 pl-6.5 text-xs text-muted-foreground">
                  <span
                    v-if="b.kind === 'sprint' && b.startsOn"
                    class="min-w-0 truncate whitespace-nowrap rounded bg-muted px-1 py-px"
                    :title="`${shortDate(b.startsOn)}${b.endsOn ? ` — ${shortDate(b.endsOn)}` : ''}`"
                  >
                    {{ sprintRange(b) }}
                  </span>
                  <span class="shrink-0 whitespace-nowrap">{{ boardCountLabel(b) }}</span>
                </div>
              </Button>
              <Button
                v-if="g.name === activeGroup && canCreateBoard && !searching"
                type="button"
                variant="ghost"
                size="xs"
                data-test="dev-sidebar-add-board"
                class="h-auto w-full justify-start gap-1.5 rounded-md border-dashed border-border/80 px-2 py-1 text-xs font-normal text-muted-foreground hover:border-primary/50 hover:bg-background hover:text-foreground focus-visible:focus-ring-inset motion-safe:active:translate-y-0 [&_svg:not(.v5b-glass-icon)]:size-3.5"
                @click="emit('create-board')"
              >
                <Plus class="size-3.5" aria-hidden="true" /> {{ tr('Добавить доску') }} </Button>
              <div v-if="g.name === activeGroup && openBoardsOf(g.boards).length === 0 && !searching" class="px-2 py-1.5 text-xs text-muted-foreground">
                <p>{{ tr('В проекте нет открытых досок') }}</p>
                <Button
                  v-if="archivedCount > 0"
                  type="button"
                  variant="link"
                  size="xs"
                  class="mt-0.5 h-auto border-0 p-0 text-xs font-normal text-muted-foreground underline-offset-2 hover:text-foreground"
                  @click="emit('open-archive')"
                >{{ tr('Закрытые — в «Архиве»') }}</Button>
              </div>
            </div>
          </div>
        </template>

        <!-- Все проекты (по личным папкам и дереву продуктов) -->
        <div
          v-if="restGroups.length > 0"
          class="px-1.5 pb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground"
          :class="favGroups.length > 0 ? 'pt-2' : ''"
        > {{ tr('Проекты') }} </div>

        <template v-for="f in folderGroups" :key="f.name || '__none__'">
          <div
            v-if="f.name"
            class="mt-1 flex items-center gap-1 rounded px-1 py-0.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground transition-colors"
            :class="dragProject ? 'hover:bg-primary/10' : ''"
            @dragover.prevent
            @drop.prevent="dragProject ? moveToFolder(dragProject, f.name) : undefined"
          >
            <Button
              type="button"
              variant="ghost"
              size="xs"
              class="h-auto min-h-6 min-w-0 flex-1 justify-start gap-1 rounded border-0 px-0 py-0.5 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground hover:bg-transparent hover:text-foreground active:bg-transparent motion-safe:active:translate-y-0 [&_svg:not(.v5b-glass-icon)]:size-3"
              :title="isFolderCollapsed(f.name) ? tr('Развернуть папку') : tr('Свернуть папку')"
              @click="toggleFolder(f.name)"
            >
              <ChevronRight v-if="isFolderCollapsed(f.name)" class="size-3 shrink-0" aria-hidden="true" />
              <ChevronDown v-else class="size-3 shrink-0" aria-hidden="true" />
              <span class="min-w-0 flex-1 truncate">{{ f.name }}</span>
              <span class="font-normal">{{ f.projects.length }}</span>
            </Button>
          </div>

          <template v-if="!f.name || !isFolderCollapsed(f.name)">
            <template v-for="g in f.projects" :key="g.name">
              <div
                v-if="f.headings.has(g.name)"
                class="mt-1 truncate px-2 py-0.5 text-xs font-medium text-muted-foreground"
                :title="tr('Продукт «{v0}»', { v0: f.headings.get(g.name) })"
              >{{ f.headings.get(g.name) }}</div>
              <div
                class="mb-1"
                :class="f.name ? 'pl-1.5' : ''"
                :style="f.depths.get(g.name) ? { marginLeft: `${Math.min(f.depths.get(g.name)!, 3) * 10}px` } : undefined"
              >
                <div
                  class="group/proj flex items-center gap-0.5 rounded-md transition-colors"
                  :class="[
                    g.name === activeGroup ? 'bg-muted/80 font-medium text-foreground' : 'text-muted-foreground hover:bg-muted/50 hover:text-foreground',
                    dragOverProject === g.name ? 'bg-primary/10 ring-1 ring-primary/40' : '',
                  ]"
                  :data-test="`dev-sidebar-project-${g.projectId ?? 'none'}`"
                  @dragenter="onProjectDragOver(g)"
                  @dragover.prevent="onProjectDragOver(g)"
                  @dragleave="dragOverProject === g.name ? (dragOverProject = null) : undefined"
                  @drop.prevent="onProjectRowDrop(g)"
                >
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    class="size-7 shrink-0 rounded border-0 p-0 text-muted-foreground hover:bg-transparent hover:text-foreground active:bg-transparent motion-safe:active:translate-y-0 [&_svg:not(.v5b-glass-icon)]:size-3.5"
                    :data-test="`dev-sidebar-toggle-${g.projectId ?? 'none'}`"
                    :aria-expanded="isExpanded(g.name)"
                    :aria-label="isExpanded(g.name) ? tr('Свернуть доски проекта «{v0}»', { v0: g.name }) : tr('Показать доски проекта «{v0}»', { v0: g.name })"
                    @click="toggleGroupExpanded(g.name)"
                  >
                    <ChevronDown v-if="isExpanded(g.name)" class="size-3.5" aria-hidden="true" />
                    <ChevronRight v-else class="size-3.5" aria-hidden="true" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    draggable="true"
                    class="h-7 min-w-0 flex-1 justify-start gap-1.5 rounded border-0 py-0 pl-0 pr-1 text-left text-xs text-current hover:bg-transparent active:bg-transparent motion-safe:active:translate-y-0"
                    :class="g.name === activeGroup ? 'font-medium' : 'font-normal'"
                    @dragstart="dragProject = g.name"
                    @dragend="dragProject = null; archiveDropActive = false"
                    @click="pickGroup(g)"
                  >
                    <DevProjectLogo :name="g.name" :logo-url="g.logoUrl" variant="letter" fallback-class="rounded" img-class="rounded" />
                    <span class="min-w-0 flex-1 truncate">{{ groupDisplayName(g.name) }}</span>
                    <span
                      class="shrink-0 text-xs tabular-nums text-muted-foreground"
                      :title="tr('Открытых досок: {v0}', { v0: openBoardsOf(g.boards).length })"
                    >{{ openBoardsOf(g.boards).length }}</span>
                  </Button>
                  <DropdownMenu>
                    <DropdownMenuTrigger as-child>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        class="mr-0.5 size-7 shrink-0 rounded border-0 p-0 text-muted-foreground opacity-50 transition-opacity hover:bg-muted hover:text-foreground hover:opacity-100 group-hover/proj:opacity-100 motion-safe:active:translate-y-0 [&_svg:not(.v5b-glass-icon)]:size-3.5"
                        :title="tr('Действия с проектом «{v0}»', { v0: groupDisplayName(g.name) })"
                        :aria-label="tr('Действия с проектом «{v0}»', { v0: groupDisplayName(g.name) })"
                        @click.stop
                      >
                        <MoreHorizontal class="size-3.5" aria-hidden="true" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" class="w-52">
                      <DropdownMenuLabel class="truncate">{{ groupDisplayName(g.name) }}</DropdownMenuLabel>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem v-if="g.projectId != null" @click="emit('open-card', g.projectId)">
                        <LayoutGrid class="size-3.5" /> {{ tr('Карточка проекта') }} </DropdownMenuItem>
                      <DropdownMenuItem v-if="canSetVisibility?.(g.name)" @click="emit('visibility', g.name)">
                        <Lock class="size-3.5" /> {{ tr('Видимость проекта') }} </DropdownMenuItem>
                      <DropdownMenuItem v-if="g.name !== NO_PROJECT && canManageGroup?.(g.name)" @click="emit('rename', g.name)">
                        <Pencil class="size-3.5" /> {{ tr('Переименовать') }} </DropdownMenuItem>
                      <DropdownMenuItem @click="toggleFav(g)">
                        <Star class="size-3.5" /> {{ tr('В избранное') }} </DropdownMenuItem>
                      <DropdownMenuItem @click="askFolder(g)">
                        <FolderTree class="size-3.5" /> {{ projectFolders[keyOfGroup(g)] ? tr('Переложить в папку') : tr('В папку…') }}
                      </DropdownMenuItem>
                      <DropdownMenuItem v-if="projectFolders[keyOfGroup(g)]" @click="moveToFolder(g.name, '')"> {{ tr('Убрать из папки') }} </DropdownMenuItem>
                      <DropdownMenuSeparator v-if="canManageGroup?.(g.name)" />
                      <DropdownMenuItem v-if="canManageGroup?.(g.name)" class="text-destructive focus:text-destructive" @click="emit('archive', g.name)">
                        <Archive class="size-3.5" /> {{ tr('В архив') }} </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>

                <div v-if="isExpanded(g.name)" class="mt-0.5 space-y-0.5 pl-4">
                  <Button
                    v-for="b in matchingBoards(g)"
                    :key="b.id"
                    type="button"
                    variant="ghost"
                    size="sm"
                    draggable="true"
                    :data-test="`dev-sidebar-board-${b.id}`"
                    class="block h-auto w-full rounded-md px-2 py-1.5 text-left font-normal transition-colors focus-visible:focus-ring-inset motion-safe:active:translate-y-0"
                    :class="[
                      b.id === activeBoardId
                        ? 'border-primary bg-background shadow-sm hover:bg-background'
                        : 'border-transparent hover:border-border hover:bg-background/60',
                      dragBoard?.id === b.id ? 'opacity-50' : '',
                      dragOverBoardId === b.id ? 'border-primary bg-primary/10 ring-1 ring-primary/40' : '',
                    ]"
                    @dragstart="onBoardDragStart(b.id, g.name)"
                    @dragend="dragBoard = null; dragOverBoardId = null"
                    @dragover.prevent="onBoardDragOver(b.id)"
                    @dragleave="dragOverBoardId === b.id ? (dragOverBoardId = null) : undefined"
                    @drop.prevent="onBoardDrop(b.id, g.name)"
                    @click="emit('select-board', b.id)"
                  >
                    <div class="flex items-center gap-1.5">
                      <span
                        class="grid size-5 shrink-0 place-items-center rounded text-xs font-semibold leading-none text-white"
                        :style="{ backgroundColor: avatarColor(b.short) }"
                      >{{ railBadge(b.short) }}</span>
                      <span class="min-w-0 flex-1 truncate text-xs font-medium text-foreground">{{ b.short }}</span>
                    </div>
                    <div class="mt-0.5 flex min-w-0 items-center gap-1.5 pl-6.5 text-xs text-muted-foreground">
                      <span
                        v-if="b.kind === 'sprint' && b.startsOn"
                        class="min-w-0 truncate whitespace-nowrap rounded bg-muted px-1 py-px"
                        :title="`${shortDate(b.startsOn)}${b.endsOn ? ` — ${shortDate(b.endsOn)}` : ''}`"
                      >
                        {{ sprintRange(b) }}
                      </span>
                      <span class="shrink-0 whitespace-nowrap">{{ boardCountLabel(b) }}</span>
                    </div>
                  </Button>
                  <Button
                    v-if="g.name === activeGroup && canCreateBoard && !searching"
                    type="button"
                    variant="ghost"
                    size="xs"
                    data-test="dev-sidebar-add-board"
                    class="h-auto w-full justify-start gap-1.5 rounded-md border-dashed border-border/80 px-2 py-1 text-xs font-normal text-muted-foreground hover:border-primary/50 hover:bg-background hover:text-foreground focus-visible:focus-ring-inset motion-safe:active:translate-y-0 [&_svg:not(.v5b-glass-icon)]:size-3.5"
                    @click="emit('create-board')"
                  >
                    <Plus class="size-3.5" aria-hidden="true" /> {{ tr('Добавить доску') }} </Button>
                  <div v-if="g.name === activeGroup && openBoardsOf(g.boards).length === 0 && !searching" class="px-2 py-1.5 text-xs text-muted-foreground">
                    <p>{{ tr('В проекте нет открытых досок') }}</p>
                    <Button
                      v-if="archivedCount > 0"
                      type="button"
                      variant="link"
                      size="xs"
                      class="mt-0.5 h-auto border-0 p-0 text-xs font-normal text-muted-foreground underline-offset-2 hover:text-foreground"
                      @click="emit('open-archive')"
                    >{{ tr('Закрытые — в «Архиве»') }}</Button>
                  </div>
                </div>
              </div>
            </template>
          </template>
        </template>

        <!-- Новый проект без досок вообще: не попал в visibleGroups, но право создать доску есть. -->
        <div v-if="activeGroup && !searching && !activeGroupInList" class="px-2 py-3 text-center text-xs text-muted-foreground">
          <p>{{ tr('В проекте нет открытых досок') }}</p>
          <Button
            v-if="canCreateBoard"
            type="button"
            variant="outline"
            size="xs"
            data-test="dev-sidebar-add-board"
            class="mt-2 gap-1 [&_svg:not(.v5b-glass-icon)]:size-3.5"
            @click="emit('create-board')"
          >
            <Plus class="size-3.5" aria-hidden="true" /> {{ tr('Добавить доску') }} </Button>
          <Button
            v-else-if="archivedCount > 0"
            type="button"
            variant="link"
            size="xs"
            class="mt-1 block h-auto w-full border-0 p-0 text-xs font-normal text-muted-foreground underline-offset-2 hover:text-foreground"
            @click="emit('open-archive')"
          >{{ tr('Закрытые — в «Архиве»') }}</Button>
        </div>

        <p v-if="searching && favGroups.length === 0 && restGroups.length === 0" class="px-2 py-4 text-center text-xs text-muted-foreground"> {{ tr('Ничего не найдено') }} </p>
      </div>

      <!-- Архив — закрытые доски всех проектов; принимает перетаскивание проекта. -->
      <div
        class="border-t border-border px-1.5 py-1.5 transition-colors"
        :class="archiveDropActive ? 'bg-[var(--v5b-destructive-soft-bg)]' : ''"
        @dragover.prevent="dragProject ? (archiveDropActive = true) : undefined"
        @dragleave="archiveDropActive = false"
        @drop.prevent="onArchiveDrop"
      >
        <Button
          type="button"
          variant="ghost"
          size="sm"
          class="h-auto w-full justify-start rounded-md border-0 px-2 py-1.5 text-left text-sm font-normal text-muted-foreground hover:bg-background/60 hover:text-foreground motion-safe:active:translate-y-0"
          @click="emit('open-archive')"
        >
          <GlassIcon name="archive" :size="18" />
          <span class="min-w-0 flex-1 truncate">{{ tr('Архив') }}</span>
          <span class="text-xs tabular-nums" :title="tr('Закрытых досок: {v0}', { v0: archivedCount })">{{ archivedCount }}</span>
        </Button>
      </div>
    </template>

    <!-- Общая ручка панелей с широкой зоной захвата по правой кромке и клавиатурным управлением. -->
    <div
      role="separator"
      aria-orientation="vertical"
      :aria-label="tr('Изменить ширину панели проектов и досок')"
      :aria-valuenow="width"
      aria-valuemin="180"
      aria-valuemax="480"
      tabindex="0"
      class="panel-resize-handle absolute inset-y-0 right-0 hidden w-1.5 cursor-col-resize focus-visible:bg-primary/40 focus-visible:outline-none md:block"
      :title="tr('Потяните или используйте стрелки ←/→, чтобы изменить ширину панели проектов и досок')"
      @pointerdown="emit('start-resize', $event)"
      @keydown.left.prevent="emit('resize-step', -16)"
      @keydown.right.prevent="emit('resize-step', 16)"
      @keydown.home.prevent="emit('resize-step', -1000)"
      @keydown.end.prevent="emit('resize-step', 1000)"
    ></div>
  </aside>
  </template>
</template>
