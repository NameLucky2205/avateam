<script setup lang="ts">
// Дерево вики: папки и страницы, сворачивание веток, перетаскивание внутрь
// узла или между соседями, переименование на месте. Дерево ничего не грузит и не сохраняет — только
// показывает узлы и сообщает родителю, что с ними хотят сделать.
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import type { WikiKind, WikiPageMeta } from '../api';
import {
  buildWikiRows, descendantIds, dropZoneAt, formatWikiLocation, planWikiDrop, planWikiLevelUp, planWikiShift, planWikiToRoot, revealPath,
  type WikiDropZone, type WikiPlacement,
} from './wiki-tree';
import { iconKeysToLoad, loadIconUrl } from './wiki-icon';
import WikiIconView from './WikiIconView.vue';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu';
import {
  Archive, ArchiveRestore, ArrowDown, ArrowUp, ChevronRight, Copy, CornerLeftUp, FilePlus, FolderPlus,
  Loader2, Lock, LockOpen, MoreHorizontal, Pencil, Star, Trash2,
} from '@/components/icons';
import { t } from '@/i18n';

const props = withDefaults(defineProps<{
  pages: WikiPageMeta[];
  selectedId: number | null;
  /** Куда создают кнопки в шапке: в открытую папку или рядом с открытой страницей. */
  defaultParentId: number | null;
  loading: boolean;
  error: string;
  /** Администратор: ставит «только администраторам» (GitLab #134). */
  isManager?: boolean;
  canManageContent?: boolean;
  supportLayout?: boolean;
}>(), { canManageContent: true });
const emit = defineEmits<{
  (e: 'open', id: number): void;
  (e: 'create', kind: WikiKind, parentId: number | null): void;
  (e: 'rename', id: number, title: string): void;
  (e: 'move', id: number, to: WikiPlacement): void;
  (e: 'remove', page: WikiPageMeta): void;
  (e: 'favorite', page: WikiPageMeta): void;
  (e: 'archive', page: WikiPageMeta, archived: boolean): void;
  (e: 'duplicate', page: WikiPageMeta): void;
  (e: 'admin-only', page: WikiPageMeta, on: boolean): void;
}>();

/** Править, переносить, архивировать и удалять узел (GitLab #134); без поля — решает сервер. */
function editable(p: WikiPageMeta): boolean {
  return props.canManageContent !== false && p.canEdit !== false;
}

// Свёрнутые ветки живут в браузере: раскрытое однажды дерево не должно
// схлопываться при каждом входе.
const COLLAPSED_KEY = 'avateam.wiki.collapsed';
function readCollapsed(): Set<number> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '[]');
    return new Set(Array.isArray(raw) ? raw.filter((x): x is number => Number.isInteger(x)) : []);
  } catch {
    return new Set();
  }
}
const collapsed = ref<Set<number>>(readCollapsed());
const treeEl = ref<HTMLElement | null>(null);
function setCollapsed(next: Set<number>): void {
  collapsed.value = next;
  localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...next]));
}
function toggle(id: number): void {
  const next = new Set(collapsed.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  setCollapsed(next);
}
/*
 * Только что созданный узел подсвечен несколько секунд.
 *
 * Было (жучок №147): новая страница открывалась и выделялась так же, как
 * любая открытая, — среди соседей её приходилось искать глазами, и казалось,
 * что она не появилась. Подсветка «новой» гаснет сама.
 */
const FRESH_MS = 2500;
const freshId = ref<number | null>(null);
let freshTimer: ReturnType<typeof setTimeout> | undefined;
function markFresh(id: number): void {
  clearTimeout(freshTimer);
  freshId.value = id;
  freshTimer = setTimeout(() => { freshId.value = null; }, FRESH_MS);
}
onBeforeUnmount(() => clearTimeout(freshTimer));

/**
 * Раскрыть предков узла — при открытии страницы по ссылке она должна быть
 * видна; fresh — узел только что создан, подсветить его как новый.
 */
function reveal(id: number, opts: { fresh?: boolean } = {}): void {
  setCollapsed(revealPath(props.pages, id, collapsed.value));
  if (opts.fresh) markFresh(id);
  // Раскрыть мало: новая или открытая по ссылке страница могла оказаться ниже
  // края дерева, и её не было видно (жучок №147).
  void nextTick(() => {
    treeEl.value?.querySelector(`[data-wiki-id="${id}"]`)?.scrollIntoView({ block: 'nearest' });
  });
}
defineExpose({ reveal });

/**
 * Дерево показывает живые страницы; архивные живут отдельным списком внизу, а
 * избранное — отдельным списком вверху. Это не три источника, а один: сервер
 * отдаёт всё дерево разом, а раскладывает его вид.
 */
const live = computed(() => props.pages.filter((p) => !p.archivedAt));
const rows = computed(() => buildWikiRows(live.value, collapsed.value));
const favorites = computed(() => props.pages.filter((p) => p.isFavorite && !p.archivedAt));
/** В архиве показываем только верх ветки: подстраницы уехали вместе с ней. */
const archivedRoots = computed(() => {
  const archived = props.pages.filter((p) => p.archivedAt);
  const ids = new Set(archived.map((p) => p.id));
  return archived.filter((p) => p.parentId == null || !ids.has(p.parentId));
});
const showArchive = ref(false);
/** Меню строки открывается и правой кнопкой — как в привычных файловых деревьях. */
const menuOpenId = ref<number | null>(null);

// Картинки-иконки тянем один раз на всё дерево: иначе каждая строка делала бы
// свой запрос, а их сотни.
watch(() => props.pages, async (pages) => {
  for (const key of iconKeysToLoad(pages.map((p) => p.icon))) await loadIconUrl(key);
}, { immediate: true });

const rootLabel = computed(() => (props.supportLayout ? t('База знаний') : t('Вики')));
const createHint = computed(() => formatWikiLocation(live.value, props.defaultParentId, rootLabel.value));

// ── перетаскивание: внутрь строки, между строк или на верхний уровень ──
//
// Жучок №80: строка принимала узел только «внутрь», и поднять подстатью было
// нельзя — дерево предлагало вложить её в соседа. Теперь у строки три зоны:
// верхняя и нижняя кромки ставят узел между строк (рисуется линия), середина
// вкладывает (подсвечивается вся строка). Внизу дерева — словами, куда упадёт.
const dragId = ref<number | null>(null);
/** Где сейчас курсор: строка и зона на ней; 'root' — полоска внизу. */
const dropAt = ref<{ targetId: number; zone: WikiDropZone } | 'root' | null>(null);

const byId = computed(() => new Map(props.pages.map((p) => [p.id, p])));
function titleOf(id: number | null): string {
  return id == null ? '' : byId.value.get(id)?.title ?? '';
}

/** Перенос для текущего положения курсора; null — сюда нельзя или незачем. */
const dropPlan = computed<WikiPlacement | null>(() => {
  const drag = dragId.value;
  const at = dropAt.value;
  if (drag == null || at == null) return null;
  if (at === 'root') return planWikiToRoot(live.value, drag);
  const row = rows.value.find((r) => r.node.id === at.targetId);
  return planWikiDrop(live.value, drag, at.targetId, at.zone, row?.expanded ?? false);
});

/** Подсказка словами: линия и подсветка понятны не всем и не сразу. */
const dropHint = computed(() => {
  if (dragId.value == null) return '';
  const plan = dropPlan.value;
  if (!plan) return blockedReason(dragId.value, dropAt.value);
  const where = plan.parentId == null ? t('на верхний уровень') : t('в «{v0}»', { v0: titleOf(plan.parentId) });
  return plan.beforeId == null ? t('{v0}, в конец', { v0: where }) : t('{v0}, перед «{v1}»', { v0: where, v1: titleOf(plan.beforeId) });
});

/** Почему узел сюда не ляжет: нельзя по правилам или он уже здесь. */
function blockedReason(drag: number, at: typeof dropAt.value): string {
  if (at == null) return t('Наведите на строку: середина — внутрь, край — между строк');
  if (at === 'root') return t('Уже на верхнем уровне, последним');
  if (at.targetId === drag || descendantIds(live.value, drag).has(at.targetId)) {
    return t('Нельзя: в себя и в свою подстраницу');
  }
  return t('Уже здесь');
}

/** Курсор ушёл из дерева — линия и подсветка не должны висеть на последней строке. */
function onTreeDragLeave(e: DragEvent): void {
  const into = e.relatedTarget;
  if (!(into instanceof Node) || !(e.currentTarget as HTMLElement).contains(into)) dropAt.value = null;
}

function onDragStart(id: number, e: DragEvent): void {
  dragId.value = id;
  if (e.dataTransfer) {
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', String(id));
  }
}
function resetDrag(): void {
  dragId.value = null;
  dropAt.value = null;
}
function onRowDragOver(targetId: number, e: DragEvent): void {
  if (dragId.value == null) return;
  const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
  dropAt.value = { targetId, zone: dropZoneAt(e.clientY - box.top, box.height) };
  if (e.dataTransfer) e.dataTransfer.dropEffect = dropPlan.value ? 'move' : 'none';
}
function onRootDragOver(e: DragEvent): void {
  if (dragId.value == null) return;
  dropAt.value = 'root';
  if (e.dataTransfer) e.dataTransfer.dropEffect = dropPlan.value ? 'move' : 'none';
}
function onDrop(): void {
  const id = dragId.value;
  const plan = dropPlan.value;
  if (id != null && plan) {
    // Вложили в свёрнутую ветку — раскрываем, чтобы было видно, куда легло.
    if (plan.parentId != null && collapsed.value.has(plan.parentId)) toggle(plan.parentId);
    emit('move', id, plan);
  }
  resetDrag();
}
/** Как показать строку под курсором: подсветка (внутрь) или линия над/под ней. */
function dropMark(id: number): WikiDropZone | null {
  const at = dropAt.value;
  if (!dropPlan.value || at == null || at === 'root' || at.targetId !== id) return null;
  return at.zone;
}

// ── те же переносы без мыши, из меню строки ──
function moveBy(id: number, plan: WikiPlacement | null): void {
  if (plan) emit('move', id, plan);
}

// ── переименование на месте ──
const renamingId = ref<number | null>(null);
const renameDraft = ref('');

function startRename(p: WikiPageMeta): void {
  renamingId.value = p.id;
  renameDraft.value = p.title;
}
/** Поле переименования только что появилось — фокус и выделение один раз. */
function focusRename(el: unknown): void {
  if (el instanceof HTMLInputElement && document.activeElement !== el) {
    el.focus();
    el.select();
  }
}
function commitRename(): void {
  const id = renamingId.value;
  const title = renameDraft.value.trim();
  renamingId.value = null;
  if (id == null || !title) return;
  const current = props.pages.find((p) => p.id === id);
  if (current && current.title !== title) emit('rename', id, title);
}
function cancelRename(): void {
  renamingId.value = null;
}
</script>

<template>
  <aside
    ref="treeEl"
    class="flex min-h-0 w-64 flex-1 flex-col overflow-y-auto border-r border-border pr-3 max-sm:max-h-36 max-sm:w-full max-sm:flex-none max-sm:border-b max-sm:border-r-0 max-sm:pb-1 max-sm:pr-0"
    data-test="wiki-tree"
    @dragleave="onTreeDragLeave"
  >
    <div v-if="canManageContent !== false" class="mb-1 flex items-center gap-1">
      <Button
        type="button"
        variant="ghost"
        size="xs"
        class="h-auto gap-1 rounded-md border-0 px-2 py-1.5 text-xs font-medium text-primary hover:bg-primary/10 active:bg-primary/15 [&_svg:not(.v5b-glass-icon)]:size-3.5"
        data-test="wiki-tree-add-folder"
        :title="t('Новая папка {v0}', { v0: createHint })"
        @click="emit('create', 'folder', defaultParentId)"
      >
        <FolderPlus class="size-3.5" /> {{ t('Папка') }} </Button>
      <Button
        type="button"
        variant="ghost"
        size="xs"
        class="h-auto gap-1 rounded-md border-0 px-2 py-1.5 text-xs font-medium text-primary hover:bg-primary/10 active:bg-primary/15 [&_svg:not(.v5b-glass-icon)]:size-3.5"
        data-test="wiki-tree-add-page"
        :title="t('Новая страница {v0}', { v0: createHint })"
        @click="emit('create', 'page', defaultParentId)"
      >
        <FilePlus class="size-3.5" /> {{ t('Страница') }} </Button>
    </div>

    <!-- Избранное: короткий личный список поверх дерева. Своё у каждого. -->
    <template v-if="favorites.length">
      <p class="mt-1 px-2 pb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground"> {{ t('Избранное') }} </p>
      <div
        v-for="fav in favorites"
        :key="`fav-${fav.id}`"
        class="flex cursor-pointer select-none items-center gap-1.5 rounded-md px-2 py-1 text-sm transition-colors"
        :class="selectedId === fav.id ? 'bg-primary/10 text-primary' : 'text-foreground hover:bg-muted'"
        role="button"
        tabindex="0"
        @keydown.enter.self.prevent="emit('open', fav.id)"
        @keydown.space.self.prevent="emit('open', fav.id)"
        @click="emit('open', fav.id)"
      >
        <WikiIconView :icon="fav.icon" :kind="fav.kind" :title="fav.title" />
        <span class="min-w-0 flex-1 truncate">{{ fav.title }}</span>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          class="size-6 shrink-0 rounded border-0 text-status-warning-icon hover:bg-muted-foreground/15 motion-safe:active:translate-y-0 [&_svg:not(.v5b-glass-icon)]:size-3"
          :title="t('Убрать из избранного')"
          :aria-label="t('Убрать из избранного')"
          @click.stop="emit('favorite', fav)"
        >
          <Star class="size-3 fill-current" />
        </Button>
      </div>
      <div class="my-1 border-t border-border"></div>
    </template>

    <div v-if="loading" class="flex items-center gap-2 px-2 py-3 text-xs text-muted-foreground">
      <Loader2 class="size-3.5 animate-spin" /> {{ t('Загрузка…') }} </div>
    <p v-else-if="error" class="px-2 py-2 text-xs text-destructive">{{ error }}</p>
    <p v-else-if="pages.length === 0" class="px-2 py-3 text-xs leading-relaxed text-muted-foreground">
      {{ supportLayout
        ? t('Пока пусто. Создайте папку базы знаний, а внутри — статьи: папки вкладываются друг в друга.')
        : t('Пока пусто. Создайте папку проекта, а внутри — страницы: папки вкладываются друг в друга.') }}
    </p>

    <div
      v-for="row in rows"
      :key="row.node.id"
      class="group relative flex cursor-pointer select-none items-center gap-1 rounded-md py-1 pr-1 text-sm transition-colors"
      :class="[
        selectedId === row.node.id ? 'bg-primary/10 text-primary' : 'text-foreground hover:bg-muted',
        dropMark(row.node.id) === 'inside' ? 'ring-1 ring-primary bg-primary/5' : '',
        dragId === row.node.id ? 'opacity-50' : '',
        freshId === row.node.id ? 'bg-primary/20 ring-2 ring-primary/60' : '',
      ]"
      :style="{ paddingLeft: `${4 + row.depth * 14}px` }"
      :data-wiki-id="row.node.id"
      :data-wiki-depth="row.depth"
      :data-wiki-fresh="freshId === row.node.id ? 'true' : undefined"
      :draggable="editable(row.node)"
      role="button"
      tabindex="0"
      @keydown.enter.self.prevent="emit('open', row.node.id)"
      @keydown.space.self.prevent="emit('open', row.node.id)"
      @click="emit('open', row.node.id)"
      @dblclick.stop="editable(row.node) ? startRename(row.node) : undefined"
      @contextmenu.prevent="menuOpenId = row.node.id"
      @dragstart="onDragStart(row.node.id, $event)"
      @dragend="resetDrag"
      @dragover.prevent="onRowDragOver(row.node.id, $event)"
      @drop.prevent.stop="onDrop"
    >
      <!-- Линия «встанет сюда»: с отступом того уровня, куда ляжет узел. -->
      <span
        v-if="dropMark(row.node.id) === 'before' || dropMark(row.node.id) === 'after'"
        class="pointer-events-none absolute right-1 z-10 h-0.5 rounded-full bg-primary"
        :class="dropMark(row.node.id) === 'before' ? '-top-px' : '-bottom-px'"
        :style="{
          left: `${4 + (dropMark(row.node.id) === 'after' && row.expanded ? row.depth + 1 : row.depth) * 14}px`,
        }"
      ></span>
      <Button
        v-if="row.hasChildren"
        type="button"
        variant="ghost"
        size="icon-xs"
        class="size-6 shrink-0 rounded border-0 text-muted-foreground hover:bg-muted-foreground/15 motion-safe:active:translate-y-0 [&_svg:not(.v5b-glass-icon)]:size-3.5"
        :title="row.expanded ? t('Свернуть') : t('Развернуть')"
        :aria-label="row.expanded ? t('Свернуть «{v0}»', { v0: row.node.title }) : t('Развернуть «{v0}»', { v0: row.node.title })"
        :aria-expanded="row.expanded"
        @click.stop="toggle(row.node.id)"
      >
        <ChevronRight class="size-3.5 transition-transform" :class="row.expanded ? 'rotate-90' : ''" aria-hidden="true" />
      </Button>
      <span v-else class="size-6 shrink-0"></span>

      <WikiIconView
        :icon="row.node.icon"
        :kind="row.node.kind"
        :title="row.node.title"
        :expanded="row.expanded"
      />

      <input
        v-if="renamingId === row.node.id"
        :ref="focusRename"
        v-model="renameDraft"
        class="min-w-0 flex-1 rounded border border-primary bg-background px-1 text-sm outline-none"
        @click.stop
        @keydown.enter.prevent="commitRename"
        @keydown.esc.prevent="cancelRename"
        @blur="commitRename"
      />
      <span v-else class="min-w-0 flex-1 truncate">{{ row.node.title }}</span>
      <Lock
        v-if="row.node.adminOnly"
        class="size-3 shrink-0 text-status-warning-fg"
        :aria-label="t('Только администраторам')"
      />
      <Lock
        v-else-if="row.node.accessMode === 'restricted'"
        class="size-3 shrink-0 text-muted-foreground"
        :aria-label="t('Доступ только выбранным')"
      />
      <Star v-if="row.node.isFavorite" class="size-3 shrink-0 fill-current text-status-warning-icon" aria-hidden="true" />

      <span @click.stop>
        <DropdownMenu
          :open="menuOpenId === row.node.id"
          @update:open="(v: boolean) => (menuOpenId = v ? row.node.id : null)"
        >
          <DropdownMenuTrigger as-child>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              class="size-6 shrink-0 rounded border-0 opacity-0 transition-opacity hover:bg-muted-foreground/15 focus-visible:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100 [&_svg:not(.v5b-glass-icon)]:size-3.5"
              :title="t('Действия')"
              :aria-label="t('Действия со страницей «{v0}»', { v0: row.node.title })"
            >
              <MoreHorizontal class="size-3.5" aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <!-- Фокус после закрытия не возвращаем на «…»: иначе он отберёт его у поля переименования. -->
          <DropdownMenuContent align="end" class="w-52" @close-auto-focus="(e: Event) => e.preventDefault()">
            <DropdownMenuItem v-if="canManageContent !== false" @select="emit('create', 'page', row.node.id)">
              <FilePlus class="size-3.5" /> {{ row.node.kind === 'folder' ? t('Страница в папке') : t('Подстраница') }}
            </DropdownMenuItem>
            <DropdownMenuItem v-if="canManageContent !== false" @select="emit('create', 'folder', row.node.id)">
              <FolderPlus class="size-3.5" /> {{ row.node.kind === 'folder' ? t('Папка в папке') : t('Папка внутри') }}
            </DropdownMenuItem>
            <DropdownMenuSeparator v-if="canManageContent !== false" />
            <DropdownMenuItem @select="emit('favorite', row.node)">
              <Star class="size-3.5" :class="row.node.isFavorite ? 'fill-current text-status-warning-icon' : ''" />
              {{ row.node.isFavorite ? t('Убрать из избранного') : t('Добавить в избранное') }}
            </DropdownMenuItem>
            <DropdownMenuItem v-if="canManageContent !== false" @select="emit('duplicate', row.node)">
              <Copy class="size-3.5" /> {{ t('Дублировать') }} </DropdownMenuItem>
            <DropdownMenuItem v-if="editable(row.node)" @select="startRename(row.node)">
              <Pencil class="size-3.5" /> {{ t('Переименовать') }} </DropdownMenuItem>
            <DropdownMenuItem
              v-if="isManager && (row.node.adminOnly || !row.node.restricted)"
              @select="emit('admin-only', row.node, !row.node.adminOnly)"
            >
              <component :is="row.node.adminOnly ? LockOpen : Lock" class="size-3.5" />
              {{ row.node.adminOnly ? (supportLayout ? t('Открыть командам с доступом') : t('Открыть всем сотрудникам')) : t('Только администраторам') }}
            </DropdownMenuItem>
            <template v-if="editable(row.node)">
              <DropdownMenuSeparator />
              <!-- Перенос без мыши (жучок №80): недоступные пункты видны, но выключены. -->
              <DropdownMenuItem
                :disabled="!planWikiShift(live, row.node.id, 'up')"
                @select="moveBy(row.node.id, planWikiShift(live, row.node.id, 'up'))"
              >
                <ArrowUp class="size-3.5" /> {{ t('Выше среди соседей') }} </DropdownMenuItem>
              <DropdownMenuItem
                :disabled="!planWikiShift(live, row.node.id, 'down')"
                @select="moveBy(row.node.id, planWikiShift(live, row.node.id, 'down'))"
              >
                <ArrowDown class="size-3.5" /> {{ t('Ниже среди соседей') }} </DropdownMenuItem>
              <DropdownMenuItem
                :disabled="!planWikiLevelUp(live, row.node.id)"
                @select="moveBy(row.node.id, planWikiLevelUp(live, row.node.id))"
              >
                <CornerLeftUp class="size-3.5" /> {{ t('Переместить уровнем выше') }} </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem @select="emit('archive', row.node, true)">
                <Archive class="size-3.5" /> {{ t('В архив') }} </DropdownMenuItem>
              <DropdownMenuItem v-if="row.node.canDelete !== false" class="text-destructive" @select="emit('remove', row.node)">
                <Trash2 class="size-3.5" /> {{ t('Удалить') }} </DropdownMenuItem>
            </template>
          </DropdownMenuContent>
        </DropdownMenu>
      </span>
    </div>

    <!-- Архив: ветки, убранные с глаз. Ничего не потеряно — их видно и вернуть. -->
    <template v-if="archivedRoots.length">
      <Button
        type="button"
        variant="ghost"
        size="xs"
        class="mt-2 h-auto min-h-6 w-full justify-start gap-1.5 rounded-md border-0 px-2 py-1 text-xs font-medium uppercase tracking-wide text-muted-foreground hover:bg-muted focus-visible:focus-ring-inset motion-safe:active:translate-y-0 [&_svg:not(.v5b-glass-icon)]:size-3"
        @click="showArchive = !showArchive"
      >
        <ChevronRight class="size-3 transition-transform" :class="showArchive ? 'rotate-90' : ''" /> {{ t('Архивные (') }}{{ archivedRoots.length }})
      </Button>
      <template v-if="showArchive">
        <div
          v-for="a in archivedRoots"
          :key="`arch-${a.id}`"
          class="flex cursor-pointer select-none items-center gap-1.5 rounded-md px-2 py-1 text-sm text-muted-foreground transition-colors hover:bg-muted"
          role="button"
          tabindex="0"
          @keydown.enter.self.prevent="emit('open', a.id)"
          @keydown.space.self.prevent="emit('open', a.id)"
          @click="emit('open', a.id)"
        >
          <WikiIconView :icon="a.icon" :kind="a.kind" :title="a.title" />
          <span class="min-w-0 flex-1 truncate">{{ a.title }}</span>
          <Button
            v-if="editable(a)"
            type="button"
            variant="ghost"
            size="icon-xs"
            class="size-6 shrink-0 rounded border-0 text-muted-foreground hover:bg-muted-foreground/15 hover:text-foreground motion-safe:active:translate-y-0 [&_svg:not(.v5b-glass-icon)]:size-3.5"
            :title="t('Вернуть из архива')"
            :aria-label="t('Вернуть из архива')"
            @click.stop="emit('archive', a, false)"
          >
            <ArchiveRestore class="size-3.5" />
          </Button>
        </div>
      </template>
    </template>

    <!--
      Пока тянут узел, внизу прилипает подсказка «куда упадёт» и цель «на
      верхний уровень». Прилипает, а не стоит в конце списка: в вики из сотен
      статей до конца пришлось бы долистывать с узлом в руке. Внизу, а не
      сверху, — чтобы появление не сдвигало строки под курсором.
    -->
    <div v-if="dragId != null" class="sticky bottom-0 z-20 mt-2 space-y-1 bg-background pb-1 pt-1">
      <p
        class="truncate rounded-md px-2 py-1 text-xs"
        :class="dropPlan ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground'"
        role="status"
      >
        {{ dropHint }}
      </p>
      <div
        class="rounded-md border border-dashed px-2 py-2 text-center text-xs transition-colors"
        :class="[
          planWikiToRoot(live, dragId) ? 'border-border text-muted-foreground' : 'border-border/60 text-muted-foreground',
          dropAt === 'root' && dropPlan ? 'border-primary bg-primary/5 text-primary' : '',
        ]"
        @dragover.prevent="onRootDragOver"
        @drop.prevent="onDrop"
      > {{ t('На верхний уровень, в конец') }} </div>
    </div>
  </aside>
</template>
