<script setup lang="ts">
// Переключатель проекта в шапке раздела (GitLab #387).
//
// Это прежний столбик «Проекты» слева от доски, перенесённый в выпадающий
// список целиком: избранное, папки, личный порядок перетаскиванием, меню
// проекта, «Новый проект» и «Архив». Столбик был виден только на доске, и на
// остальных экранах проект сменить было нечем; доске он оставлял меньше места.
import { computed, ref } from 'vue';
import { openPromptDialog } from '@/lib/confirm-dialog';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu, DropdownMenuTrigger, DropdownMenuContent,
  DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuItem,
} from '@/components/ui/dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Archive, ChevronDown, ChevronRight, FolderTree, GlassIcon, LayoutGrid, Lock, MoreHorizontal, Pencil, Plus, Star } from '@/components/icons';
import DevProductStrip from './DevProductStrip.vue';
import DevProjectLogo from './DevProjectLogo.vue';
import { groupDisplayName, NO_PROJECT, openBoardsOf, projectsUnderProducts, type BoardGroup } from './board-groups';
import {
  assignFolder, folderNames, moveInOrder, projectKey, projectsByFolder, projectsInPersonalOrder, toggleKey,
} from './board-prefs';
import {
  collapsedFolders, favProjects, projectFolders, projectOrder,
  setCollapsedFolders, setFavProjects, setProjectFolders, setProjectOrder,
} from './board-prefs-store';
import type { ProductScope, ProductStrip } from './product-scope';
import { t as tr } from '@/i18n';

const props = defineProps<{
  /** Подпись на кнопке: текущий проект. */
  title: string;
  /** Проект экрана; null — «Все проекты» или доска без проекта. */
  projectId: number | null;
  /** Открыта доска, не привязанная к проекту. */
  looseOpen: boolean;
  archiveOpen: boolean;
  /** Все группы досок и те из них, что показывает список, в личном порядке. */
  groups: readonly BoardGroup[];
  visibleGroups: readonly BoardGroup[];
  archivedCount: number;
  /** Отбор по продукту; null — не показывать. */
  strip: ProductStrip | null;
  scope: ProductScope;
  scopeIds: ReadonlySet<number> | null;
  canManageGroup: (name: string) => boolean;
  canSetVisibility: (name: string) => boolean;
}>();
const emit = defineEmits<{
  (e: 'pick', projectId: number | null): void;
  (e: 'pick-loose'): void;
  (e: 'open-archive'): void;
  (e: 'create'): void;
  (e: 'open-card', projectId: number): void;
  (e: 'visibility' | 'rename' | 'archive' | 'archive-drop', group: string): void;
  (e: 'scope', scope: ProductScope): void;
}>();

const open = ref(false);
const currentLogoUrl = computed(() => (
  props.projectId == null || props.looseOpen || props.archiveOpen
    ? null
    : props.groups.find((g) => g.projectId === props.projectId)?.logoUrl ?? null
));
/** Действие уводит из списка — список закрываем, чтобы он не остался поверх нового экрана или окна. */
function act(run: () => unknown): void {
  open.value = false;
  void run();
}
function pick(g: BoardGroup): void {
  const id = g.projectId;
  act(() => (id == null ? emit('pick-loose') : emit('pick', id)));
}
function isCurrent(g: BoardGroup): boolean {
  if (props.archiveOpen) return false;
  return g.projectId == null ? props.looseOpen : g.projectId === props.projectId;
}

/** Ключ проекта в личных настройках: id записи, у групп без карточки — имя. */
function keyOfGroup(name: string): string {
  const g = props.groups.find((x) => x.name === name);
  return projectKey({ name, projectId: g?.projectId ?? null });
}
function isFavProject(name: string): boolean {
  return favProjects.value.includes(keyOfGroup(name));
}
function toggleFav(name: string): void {
  setFavProjects(toggleKey(favProjects.value, keyOfGroup(name)));
}

const favGroups = computed(() => props.visibleGroups.filter((g) => isFavProject(g.name)));
const restGroups = computed(() => props.visibleGroups.filter((g) => !isFavProject(g.name)
  && (!props.scopeIds || (g.projectId != null && props.scopeIds.has(g.projectId)))));
/** Избранный проект, у которого не осталось открытых досок, — целиком в архиве. */
function isArchivedGroup(name: string): boolean {
  const g = props.groups.find((x) => x.name === name);
  return !!g && g.boards.length > 0 && g.boards.every((b) => b.closedAt);
}

/*
 * Папки проектов (жучок №52).
 *
 * Список слева — два десятка проектов подряд, и найти в нём свой можно только
 * перечитав весь. Папка личная: у каждого своя группировка, и перекладывать
 * чужой список никто не должен.
 */
const folderGroups = computed(() =>
  // Внутри папки вложенные проекты идут сразу за родителем (GitLab #372).
  projectsByFolder(restGroups.value, projectFolders.value).map((f) => {
    const tree = projectsUnderProducts(f.projects);
    return {
      ...f, projects: tree.map((t) => t.group), depths: new Map(tree.map((t) => [t.group.name, t.depth])),
      // Продукт, которого строкой в списке нет, — подписью над своими проектами (GitLab #386).
      headings: new Map(tree.flatMap((t) => (t.heading ? [[t.group.name, t.heading] as const] : []))),
    };
  })
);

const existingFolders = computed(() => folderNames(projectFolders.value));

function isCollapsed(name: string): boolean {
  return collapsedFolders.value.includes(name);
}

function toggleFolder(name: string): void {
  setCollapsedFolders(toggleKey(collapsedFolders.value, name));
}

/** Положить проект в папку. Пустой ответ — вынуть из папок. */
function moveToFolder(group: string, folder: string): void {
  setProjectFolders(assignFolder(projectFolders.value, keyOfGroup(group), folder));
}

/** Спросить имя папки: существующие подсказываем, новую разрешаем набрать. */
async function askFolder(group: string): Promise<void> {
  const hint = existingFolders.value.length
    ? tr('Уже есть: {v0}\n', { v0: existingFolders.value.join(', ') })
    : '';
  const current = projectFolders.value[keyOfGroup(group)] ?? '';
  const name = await openPromptDialog({
    title: tr('Папка для «{v0}»', { v0: group }),
    message: tr('{v0}Укажите название папки. Пустая строка — вынуть из папки.', { v0: hint }),
    defaultValue: current,
    placeholder: tr('Название папки'),
    confirmLabel: tr('Сохранить'),
  });
  if (name == null) return;
  moveToFolder(group, name);
}

/** Переименовать папку целиком — вместе со всеми её проектами. */
async function renameFolder(name: string): Promise<void> {
  const next = await openPromptDialog({
    title: tr('Переименовать папку «{v0}»', { v0: name }),
    message: tr('Введите новое название папки:'),
    defaultValue: name,
    confirmLabel: tr('Сохранить'),
  });
  if (next == null) return;
  const target = next.trim();
  const updated: Record<string, string> = {};
  for (const [key, folder] of Object.entries(projectFolders.value)) {
    if (folder !== name) updated[key] = folder;
    else if (target) updated[key] = target;
  }
  setProjectFolders(updated);
  if (target && isCollapsed(name)) {
    setCollapsedFolders([...collapsedFolders.value.filter((n) => n !== name), target]);
  }
}

// Личный порядок проектов: перетаскивание проекта на проект меняет очерёдность.
const dragProject = ref<string | null>(null);
const archiveDropActive = ref(false);
function reorderProject(dragged: string, before: string): void {
  if (dragged === before) return;
  const visible = projectsInPersonalOrder(props.groups, projectOrder.value).map((g) => keyOfGroup(g.name));
  setProjectOrder(moveInOrder(projectOrder.value, keyOfGroup(dragged), keyOfGroup(before), visible));
}

/** Проект бросили на «Архив»: доски закроются только после подтверждения с цифрами. */
function onProjectDrop(): void {
  const name = dragProject.value;
  dragProject.value = null;
  archiveDropActive.value = false;
  if (name) act(() => emit('archive-drop', name));
}
</script>

<template>
  <Popover v-model:open="open">
    <PopoverTrigger as-child>
      <Button
        type="button"
        variant="outline"
        size="xs"
        data-test="project-switcher"
        class="min-w-0 max-w-64 shrink-0 gap-1 [&_svg:not(.v5b-glass-icon)]:size-3.5"
        :aria-label="tr('Проект: {v0}. Сменить проект', { v0: title })"
        :title="tr('Проект: {v0}', { v0: title })"
      >
        <span class="shrink-0 text-muted-foreground">{{ tr('Проект:') }}</span>
        <DevProjectLogo v-if="currentLogoUrl" :name="title" :logo-url="currentLogoUrl" variant="tiny" data-test="project-switcher-logo" />
        <span class="truncate" data-test="project-switcher-title">{{ title }}</span>
        <ChevronDown class="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      </Button>
    </PopoverTrigger>
    <PopoverContent
      align="start"
      class="flex max-h-[min(70vh,var(--reka-popover-content-available-height))] w-80 max-w-[calc(100vw-1rem)] flex-col overflow-hidden p-0"
    >
      <!-- Подпись — на вложенном блоке: общее окно атрибуты внутрь не передаёт. -->
      <div role="group" :aria-label="tr('Выбор проекта')" data-test="project-switcher-list" class="flex min-h-0 flex-1 flex-col">
      <DevProductStrip v-if="strip" class="border-b border-border p-2" :strip="strip" :scope="scope" @pick="(s) => emit('scope', s)" />
      <div class="px-1.5 pt-1.5">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-test="project-switcher-all"
          class="h-auto w-full justify-start rounded-md border-0 px-2 py-1.5 text-left text-sm transition-colors motion-safe:active:translate-y-0"
          :class="projectId == null && !looseOpen && !archiveOpen
            ? 'bg-muted font-medium text-foreground hover:bg-muted'
            : 'font-normal text-muted-foreground hover:bg-muted/60 hover:text-foreground'"
          :title="tr('Разбор и вики по всем проектам сразу')"
          @click="act(() => emit('pick', null))"
        >{{ tr('Все проекты') }}</Button>
      </div>
      <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain px-1.5 pb-1 pt-2">
        <template v-if="favGroups.length > 0">
          <div class="px-1.5 pb-1 text-xs font-medium text-muted-foreground"> {{ tr('Избранные') }} </div>
          <div
            v-for="g in favGroups"
            :key="`fav-${g.name}`"
            class="group/proj mb-0.5 flex items-center gap-0.5 rounded-md transition-colors"
            :class="isCurrent(g)
              ? 'bg-muted font-medium text-foreground'
              : 'font-normal text-muted-foreground hover:bg-muted/60 hover:text-foreground'"
          >
            <Button
              type="button"
              variant="ghost"
              size="sm"
              draggable="true"
              class="h-auto min-w-0 flex-1 justify-start rounded-md border-0 py-1.5 pl-2 pr-1 text-left text-sm text-current hover:bg-transparent active:bg-transparent focus-visible:focus-ring-inset motion-safe:active:translate-y-0 [&_svg:not(.v5b-glass-icon)]:size-3.5"
              :class="isCurrent(g) ? 'font-medium' : 'font-normal'"
              @dragstart="dragProject = g.name"
              @dragend="dragProject = null; archiveDropActive = false"
              @dragover.prevent
              @drop.prevent="dragProject ? reorderProject(dragProject, g.name) : undefined"
              @click="pick(g)"
            >
              <DevProjectLogo :name="g.name" :logo-url="g.logoUrl" variant="letter" />
              <span class="min-w-0 flex-1 truncate">{{ groupDisplayName(g.name) }}</span>
              <!-- Избранный проект, у которого закрыли все доски, не исчезает
                   молча: он остаётся на виду с пометкой, куда уехал. -->
              <span
                v-if="isArchivedGroup(g.name)"
                class="shrink-0 rounded bg-muted px-1 text-xs uppercase tracking-wide text-muted-foreground"
                :title="tr('У проекта не осталось открытых досок — он в архиве')"
              >{{ tr('архив') }}</span>
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              class="size-6 shrink-0 rounded border-0 p-0 text-status-warning-icon hover:bg-muted [&_svg:not(.v5b-glass-icon)]:size-3.5"
              :title="tr('Убрать из избранного')"
              :aria-label="tr('Убрать «{v0}» из избранного', { v0: groupDisplayName(g.name) })"
              @click.stop="toggleFav(g.name)"
            >
              <Star class="size-3.5 fill-current" aria-hidden="true" />
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger as-child>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  data-test="fav-project-menu"
                  class="mr-0.5 size-6 shrink-0 rounded border-0 p-0 text-muted-foreground opacity-60 hover:bg-muted hover:text-foreground hover:opacity-100 [&_svg:not(.v5b-glass-icon)]:size-3.5"
                  :title="tr('Действия с проектом')"
                  :aria-label="tr('Действия с проектом «{v0}»', { v0: groupDisplayName(g.name) })"
                  @click.stop
                >
                  <MoreHorizontal class="size-3.5" aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" class="w-52">
                <DropdownMenuLabel class="truncate">{{ groupDisplayName(g.name) }}</DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuItem v-if="canSetVisibility(g.name)" @click="act(() => emit('visibility', g.name))">
                  <Lock class="size-3.5" /> {{ tr('Видимость проекта') }} </DropdownMenuItem>
                <DropdownMenuItem v-if="g.projectId != null" data-test="project-open-card" @click="act(() => emit('open-card', g.projectId!))">
                  <LayoutGrid class="size-3.5" /> {{ tr('Карточка проекта') }} </DropdownMenuItem>
                <DropdownMenuItem v-if="g.name !== NO_PROJECT" @click="act(() => emit('rename', g.name))">
                  <Pencil class="size-3.5" /> {{ tr('Переименовать') }} </DropdownMenuItem>
                <DropdownMenuItem @click="toggleFav(g.name)">
                  <Star class="size-3.5" /> {{ tr('Убрать из избранного') }} </DropdownMenuItem>
                <DropdownMenuItem @click="act(() => askFolder(g.name))">
                  <FolderTree class="size-3.5" />
                  {{ projectFolders[keyOfGroup(g.name)] ? tr('Переложить в папку') : tr('В папку…') }}
                </DropdownMenuItem>
                <DropdownMenuItem
                  v-if="projectFolders[keyOfGroup(g.name)]"
                  @click="moveToFolder(g.name, '')"
                >
                  <FolderTree class="size-3.5" /> {{ tr('Вынуть из папки') }} </DropdownMenuItem>
                <DropdownMenuSeparator v-if="canManageGroup(g.name) && !isArchivedGroup(g.name)" />
                <DropdownMenuItem
                  v-if="canManageGroup(g.name) && !isArchivedGroup(g.name)"
                  class="text-destructive"
                  @click="act(() => emit('archive', g.name))"
                >
                  <Archive class="size-3.5" /> {{ tr('Перенести в архив') }} </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </template>

        <div class="flex items-center gap-1 px-1.5 pb-1 pt-1.5 text-xs font-medium text-muted-foreground">
          <span class="flex-1">{{ tr('Проекты') }}</span>
          <!-- Проект заводится здесь, а не вписыванием « · » в имя доски:
               прежде это был единственный способ, и он ниоткуда не следовал. -->
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            class="size-6 shrink-0 rounded border-0 p-0 text-muted-foreground hover:bg-muted hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5"
            :title="tr('Новый проект')"
            :aria-label="tr('Новый проект')"
            @click="act(() => emit('create'))"
          >
            <Plus class="size-3.5" aria-hidden="true" />
          </Button>
        </div>
        <!-- Папки: проекты сгруппированы личной раскладкой, каждая
             сворачивается и принимает перетаскивание проекта (жучок №52).
             Последней идёт группа без имени — проекты вне папок. -->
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
              :title="isCollapsed(f.name) ? tr('Развернуть папку') : tr('Свернуть папку')"
              :aria-expanded="!isCollapsed(f.name)"
              @click="toggleFolder(f.name)"
            >
              <ChevronRight v-if="isCollapsed(f.name)" class="size-3 shrink-0" aria-hidden="true" />
              <ChevronDown v-else class="size-3 shrink-0" aria-hidden="true" />
              <span class="min-w-0 flex-1 truncate">{{ f.name }}</span>
              <span class="font-normal">{{ f.projects.length }}</span>
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              class="size-6 shrink-0 rounded border-0 p-0 text-muted-foreground hover:bg-muted hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3"
              :title="tr('Переименовать папку')"
              :aria-label="tr('Переименовать папку «{v0}»', { v0: f.name })"
              @click.stop="act(() => renameFolder(f.name))"
            >
              <Pencil class="size-3" />
            </Button>
          </div>

          <template v-if="!f.name || !isCollapsed(f.name)">
            <template v-for="g in f.projects" :key="g.name">
            <div
              v-if="f.headings.has(g.name)" class="mt-1 truncate px-2 py-0.5 text-xs font-medium text-muted-foreground"
              data-test="product-heading" :title="tr('Продукт «{v0}»', { v0: f.headings.get(g.name) })"
            >{{ f.headings.get(g.name) }}</div>
            <div
              class="group/proj relative mb-0.5"
              :class="f.name ? 'pl-2' : ''"
              :style="f.depths.get(g.name) ? { marginLeft: `${Math.min(f.depths.get(g.name)!, 4) * 12}px` } : undefined"
              :data-depth="f.depths.get(g.name) ?? 0"
              :title="f.depths.get(g.name) ? tr('Вложенный проект') : undefined"
            >
          <Button
            type="button"
            variant="ghost"
            size="sm"
            draggable="true"
            class="h-auto w-full justify-start rounded-md border-0 py-1.5 pl-2 pr-7 text-left text-sm transition-colors focus-visible:focus-ring-inset motion-safe:active:translate-y-0"
            :class="isCurrent(g)
              ? 'bg-muted font-medium text-foreground hover:bg-muted'
              : 'font-normal text-muted-foreground hover:bg-muted/60 hover:text-foreground'"
            @dragstart="dragProject = g.name"
            @dragend="dragProject = null; archiveDropActive = false"
            @dragover.prevent
            @drop.prevent="dragProject ? reorderProject(dragProject, g.name) : undefined"
            @click="pick(g)"
          >
            <DevProjectLogo :name="g.name" :logo-url="g.logoUrl" variant="letter" />
            <span class="min-w-0 flex-1 truncate">{{ groupDisplayName(g.name) }}</span>
            <!-- Это число досок, а не задач: без подписи его читали как
                 количество задач проекта (жучок №135). Только открытых —
                 столько же, сколько в списке досок рядом: закрытые
                 живут в «Архиве» (GitLab #138). -->
            <span
              class="text-xs text-muted-foreground"
              :title="tr('Открытых досок в проекте: {v0}. Закрытые — в «Архиве»', { v0: openBoardsOf(g.boards).length })"
              :aria-label="tr('открытых досок: {v0}', { v0: openBoardsOf(g.boards).length })"
            >{{ openBoardsOf(g.boards).length }}</span>
          </Button>

          <!--
            Меню проекта: переименование, архив и избранное.

            Раньше это были три значка, появлявшиеся только при наведении:
            на экране строка выглядела пустой, и о том, что проект вообще
            можно переименовать или убрать в архив, приходилось догадываться.
            Кнопка «…» видна всегда.
          -->
          <DropdownMenu>
            <DropdownMenuTrigger as-child>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                class="absolute right-1 top-1/2 size-6 -translate-y-1/2 rounded border-0 p-0 text-muted-foreground opacity-60 transition-opacity hover:bg-muted hover:text-foreground hover:opacity-100 motion-safe:active:-translate-y-1/2 [&_svg:not(.v5b-glass-icon)]:size-3.5"
                :title="tr('Действия с проектом')"
                :aria-label="tr('Действия с проектом «{v0}»', { v0: groupDisplayName(g.name) })"
                @click.stop
              >
                <MoreHorizontal class="size-3.5" aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" class="w-52">
              <DropdownMenuLabel class="truncate">{{ groupDisplayName(g.name) }}</DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem v-if="canSetVisibility(g.name)" @click="act(() => emit('visibility', g.name))">
                <Lock class="size-3.5" /> {{ tr('Видимость проекта') }} </DropdownMenuItem>
              <DropdownMenuItem v-if="g.projectId != null" data-test="project-open-card" @click="act(() => emit('open-card', g.projectId!))">
                <LayoutGrid class="size-3.5" /> {{ tr('Карточка проекта') }} </DropdownMenuItem>
              <DropdownMenuItem v-if="g.name !== NO_PROJECT" @click="act(() => emit('rename', g.name))">
                <Pencil class="size-3.5" /> {{ tr('Переименовать') }} </DropdownMenuItem>
              <DropdownMenuItem @click="toggleFav(g.name)">
                <Star class="size-3.5" /> {{ isFavProject(g.name) ? tr('Убрать из избранного') : tr('В избранное') }}
              </DropdownMenuItem>
              <!-- Папка — личная группировка списка; проект можно и просто
                   перетащить на её заголовок. -->
              <DropdownMenuItem @click="act(() => askFolder(g.name))">
                <FolderTree class="size-3.5" />
                {{ projectFolders[keyOfGroup(g.name)] ? tr('Переложить в папку') : tr('В папку…') }}
              </DropdownMenuItem>
              <DropdownMenuItem
                v-if="projectFolders[keyOfGroup(g.name)]"
                @click="moveToFolder(g.name, '')"
              >
                <FolderTree class="size-3.5" /> {{ tr('Вынуть из папки') }} </DropdownMenuItem>
              <DropdownMenuSeparator v-if="canManageGroup(g.name) && !isArchivedGroup(g.name)" />
              <DropdownMenuItem v-if="canManageGroup(g.name) && !isArchivedGroup(g.name)" class="text-destructive" @click="act(() => emit('archive', g.name))">
                <Archive class="size-3.5" /> {{ tr('Перенести в архив') }} </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
            </div>
            </template>
          </template>
        </template>
      </div>

      <!-- архив всегда внизу: закрытые доски всех проектов; принимает
           перетаскивание проекта -->
      <div
        class="border-t border-border px-1.5 py-1.5 transition-colors"
        :class="archiveDropActive ? 'bg-[var(--v5b-destructive-soft-bg)]' : ''"
        @dragover.prevent="dragProject ? (archiveDropActive = true) : undefined"
        @dragleave="archiveDropActive = false"
        @drop.prevent="onProjectDrop"
      >
        <Button
          type="button"
          variant="ghost"
          size="sm"
          class="h-auto w-full justify-start rounded-md border-0 px-2 py-1.5 text-left text-sm transition-colors motion-safe:active:translate-y-0"
          :class="archiveOpen
            ? 'bg-muted font-medium text-foreground hover:bg-muted'
            : 'font-normal text-muted-foreground hover:bg-muted/60 hover:text-foreground'"
          @click="act(() => emit('open-archive'))"
        >
          <GlassIcon name="archive" :size="18" />
          <span class="min-w-0 flex-1 truncate">{{ tr('Архив') }}</span>
          <span class="text-xs text-muted-foreground" :title="tr('Закрытых досок: {v0}', { v0: archivedCount })">{{ archivedCount }}</span>
        </Button>
      </div>
      </div>
    </PopoverContent>
  </Popover>
</template>
