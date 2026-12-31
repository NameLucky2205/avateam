<script setup lang="ts">
/*
 * Сохранённые виды отбора задач «Разработки» (GitLab #415).
 *
 * Поддерживает личные и проектные виды, сохранение текущих фильтров, группировки
 * и сортировки, переименование, общий доступ проекту, архив/восстановление и
 * постоянную ссылку через hash-параметр devView=<id>.
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { api, type DevSavedView, type DevSavedViewFilters } from '../api';
import { parsePositiveRecordId, readHash, writeHash } from '../records/view-hash';
import { confirmAction } from '@/lib/action-help';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem,
  DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { toast } from '@/components/ui/sonner';
import {
  Archive, ArchiveRestore, Bookmark, Check, ChevronDown, Globe, Link2, Lock, Pencil, Plus, RotateCcw, Save, Users,
} from '@/components/icons';
import { t } from '@/i18n';

const props = defineProps<{
  projectId?: number | null;
  filters: DevSavedViewFilters;
  groupBy?: string | null;
  sortBy?: string | null;
}>();

const emit = defineEmits<{
  (e: 'apply', view: DevSavedView): void;
  (e: 'reset'): void;
}>();

const views = ref<DevSavedView[]>([]);
const loading = ref(false);
const activeViewId = ref<number | null>(null);
const showArchived = ref(false);
const busyId = ref<number | null>(null);

// Диалог сохранения нового вида
const saveOpen = ref(false);
const saveName = ref('');
const saveForProject = ref(false);
const saving = ref(false);

// Диалог переименования вида
const renameTarget = ref<DevSavedView | null>(null);
const renameValue = ref('');
const renaming = ref(false);

let loadSeq = 0;
let appliedHashId: number | null = null;

const privateViews = computed(() => views.value.filter((v) => !v.archivedAt && v.visibility === 'private'));
const projectViews = computed(() => views.value.filter((v) => !v.archivedAt && v.visibility === 'project'));
const archivedViews = computed(() => views.value.filter((v) => v.archivedAt !== null));
const activeView = computed(() => views.value.find((v) => v.id === activeViewId.value && !v.archivedAt) ?? null);
const canShareInProject = computed(() => props.projectId != null && props.projectId > 0);

async function applyHashViewIfNeeded(): Promise<void> {
  if (typeof api.devViews?.get !== 'function') return;
  const hashId = parsePositiveRecordId(readHash('devView'));
  if (hashId == null) {
    appliedHashId = null;
    return;
  }
  if (hashId === appliedHashId && activeViewId.value === hashId) return;
  const existing = views.value.find((v) => v.id === hashId && !v.archivedAt);
  if (existing) {
    appliedHashId = hashId;
    activeViewId.value = existing.id;
    emit('apply', existing);
    return;
  }
  try {
    const fetched = await api.devViews.get(hashId);
    if (!fetched || fetched.archivedAt) return;
    if (!views.value.some((v) => v.id === fetched.id)) {
      views.value = [...views.value, fetched];
    }
    appliedHashId = fetched.id;
    activeViewId.value = fetched.id;
    emit('apply', fetched);
  } catch {
    // Вид удалён, в архиве или недоступен пользователю по RBAC — не падаем, очищаем ссылку.
    if (readHash('devView') === String(hashId)) writeHash('devView', null);
  }
}

async function load(): Promise<void> {
  if (typeof api.devViews?.list !== 'function') return;
  const seq = ++loadSeq;
  loading.value = true;
  try {
    const res = await api.devViews.list({
      projectId: props.projectId ?? null,
      includeArchived: true,
    });
    if (seq !== loadSeq) return;
    views.value = res.items ?? [];
    await applyHashViewIfNeeded();
  } catch (e) {
    if (seq === loadSeq) {
      views.value = [];
      toast.error(e instanceof Error ? e.message : t('Не удалось загрузить сохранённые виды'));
    }
  } finally {
    if (seq === loadSeq) loading.value = false;
  }
}

watch(() => props.projectId, (next, prev) => {
  if (prev !== undefined && next !== prev) {
    activeViewId.value = null;
    appliedHashId = null;
    if (readHash('devView') != null) writeHash('devView', null);
  }
  void load();
}, { immediate: true });

function onHashSync(): void {
  void applyHashViewIfNeeded();
}

onMounted(() => {
  window.addEventListener('hashchange', onHashSync);
  window.addEventListener('popstate', onHashSync);
});

onBeforeUnmount(() => {
  window.removeEventListener('hashchange', onHashSync);
  window.removeEventListener('popstate', onHashSync);
});

function selectView(view: DevSavedView): void {
  activeViewId.value = view.id;
  appliedHashId = view.id;
  writeHash('devView', String(view.id));
  emit('apply', view);
}

function resetView(): void {
  activeViewId.value = null;
  appliedHashId = null;
  writeHash('devView', null);
  emit('reset');
}

function openSaveDialog(): void {
  saveName.value = '';
  saveForProject.value = false;
  saveOpen.value = true;
}

async function submitSave(): Promise<void> {
  if (saving.value || typeof api.devViews?.create !== 'function') return;
  const name = saveName.value.trim();
  if (!name) {
    toast.error(t('Укажите название вида'));
    return;
  }
  saving.value = true;
  try {
    const visibility = saveForProject.value && canShareInProject.value ? 'project' : 'private';
    const created = await api.devViews.create({
      projectId: props.projectId ?? null,
      name,
      visibility,
      filters: props.filters,
      groupBy: props.groupBy ?? null,
      sortBy: props.sortBy ?? null,
    });
    views.value = [...views.value, created];
    activeViewId.value = created.id;
    appliedHashId = created.id;
    writeHash('devView', String(created.id));
    saveOpen.value = false;
    toast.success(
      created.visibility === 'project'
        ? t('Вид проекта «{v0}» сохранён', { v0: created.name })
        : t('Личный вид «{v0}» сохранён', { v0: created.name }),
    );
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось сохранить вид'));
  } finally {
    saving.value = false;
  }
}

async function overwriteActiveView(): Promise<void> {
  const cur = activeView.value;
  if (!cur || !cur.canEdit || busyId.value != null || typeof api.devViews?.update !== 'function') return;
  busyId.value = cur.id;
  try {
    const updated = await api.devViews.update(cur.id, {
      filters: props.filters,
      groupBy: props.groupBy ?? null,
      sortBy: props.sortBy ?? null,
    });
    views.value = views.value.map((v) => (v.id === updated.id ? updated : v));
    toast.success(t('Отбор вида «{v0}» обновлён', { v0: updated.name }));
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось обновить вид'));
  } finally {
    busyId.value = null;
  }
}

function openRenameDialog(view: DevSavedView): void {
  renameTarget.value = view;
  renameValue.value = view.name;
}

async function submitRename(): Promise<void> {
  const target = renameTarget.value;
  if (!target || renaming.value || typeof api.devViews?.update !== 'function') return;
  const nextName = renameValue.value.trim();
  if (!nextName) {
    toast.error(t('Укажите название вида'));
    return;
  }
  renaming.value = true;
  try {
    const updated = await api.devViews.update(target.id, { name: nextName });
    views.value = views.value.map((v) => (v.id === updated.id ? updated : v));
    renameTarget.value = null;
    toast.success(t('Вид переименован в «{v0}»', { v0: updated.name }));
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось переименовать вид'));
  } finally {
    renaming.value = false;
  }
}

async function toggleVisibility(view: DevSavedView): Promise<void> {
  if (!view.canShare || busyId.value != null || typeof api.devViews?.update !== 'function') return;
  busyId.value = view.id;
  try {
    const nextVisibility = view.visibility === 'project' ? 'private' : 'project';
    const updated = await api.devViews.update(view.id, { visibility: nextVisibility });
    views.value = views.value.map((v) => (v.id === updated.id ? updated : v));
    toast.success(
      nextVisibility === 'project'
        ? t('Вид «{v0}» открыт для проекта', { v0: updated.name })
        : t('Вид «{v0}» стал личным', { v0: updated.name }),
    );
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось изменить доступ к виду'));
  } finally {
    busyId.value = null;
  }
}

async function archiveView(view: DevSavedView): Promise<void> {
  if (!view.canEdit || busyId.value != null || typeof api.devViews?.archive !== 'function') return;
  if (view.visibility === 'project') {
    const ok = await confirmAction(t('Убрать вид проекта «{v0}» в архив?', { v0: view.name }), {
      effect: t('Вид исчезнет из основного списка видов у участников проекта.'),
      scope: t('Все участники проекта с доступом к виду.'),
      undo: t('Можно вернуть из раздела «Архив» в этом же меню.'),
    });
    if (!ok) return;
  }
  busyId.value = view.id;
  try {
    const updated = await api.devViews.archive(view.id);
    views.value = views.value.map((v) => (v.id === updated.id ? updated : v));
    if (activeViewId.value === view.id) {
      activeViewId.value = null;
      appliedHashId = null;
      writeHash('devView', null);
    }
    toast.success(t('Вид «{v0}» убран в архив', { v0: updated.name }));
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось убрать вид в архив'));
  } finally {
    busyId.value = null;
  }
}

async function unarchiveView(view: DevSavedView): Promise<void> {
  if (!view.canEdit || busyId.value != null || typeof api.devViews?.unarchive !== 'function') return;
  busyId.value = view.id;
  try {
    const updated = await api.devViews.unarchive(view.id);
    views.value = views.value.map((v) => (v.id === updated.id ? updated : v));
    toast.success(t('Вид «{v0}» восстановлен', { v0: updated.name }));
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось восстановить вид'));
  } finally {
    busyId.value = null;
  }
}

async function copyShareLink(view: DevSavedView): Promise<void> {
  const base = window.location.href.split('#')[0] ?? window.location.origin;
  const rawHash = window.location.hash.replace(/^#/, '');
  const map = new Map<string, string>();
  for (const chunk of rawHash.split('&')) {
    const eq = chunk.indexOf('=');
    if (eq > 0) map.set(chunk.slice(0, eq), chunk.slice(eq + 1));
  }
  if (!map.has('view')) map.set('view', 'dev');
  if (view.projectId != null && !map.has('project')) map.set('project', String(view.projectId));
  map.set('devView', String(view.id));
  const link = `${base}#${[...map.entries()].map(([k, v]) => `${k}=${v}`).join('&')}`;
  try {
    if (!navigator.clipboard?.writeText) {
      throw new Error(t('Clipboard API недоступен'));
    }
    await navigator.clipboard.writeText(link);
    toast.success(t('Ссылка на вид скопирована'));
  } catch {
    toast.info(t('Ссылка на вид: {v0}', { v0: link }));
  }
}
</script>

<template>
  <div class="inline-flex items-center" data-test="dev-saved-views">
    <DropdownMenu>
      <DropdownMenuTrigger as-child>
        <Button
          type="button"
          variant="outline"
          size="sm"
          class="min-h-7 gap-1.5 px-2.5 text-xs font-normal [&_svg:not(.v5b-glass-icon)]:size-3.5"
          :class="activeView ? 'border-primary bg-primary/5 text-primary' : ''"
          data-test="dev-views-trigger"
        >
          <Bookmark class="size-3.5 shrink-0" aria-hidden="true" />
          <span class="max-w-40 truncate">{{ activeView ? activeView.name : t('Свой вид') }}</span>
          <ChevronDown class="!size-3 shrink-0 opacity-60" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>

      <DropdownMenuContent align="start" class="w-76">
        <div v-if="loading" class="px-2.5 py-2 text-xs text-muted-foreground">{{ t('Загрузка видов…') }}</div>

        <template v-else>
          <template v-if="privateViews.length">
            <DropdownMenuLabel class="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
              <Lock class="size-3" aria-hidden="true" /> {{ t('Личные виды') }} </DropdownMenuLabel>
            <div
              v-for="v in privateViews"
              :key="v.id"
              class="flex items-center gap-0.5 pr-1"
              :data-test="`dev-view-row-${v.id}`"
            >
              <DropdownMenuItem
                class="min-h-7 min-w-0 flex-1 cursor-pointer gap-1.5 text-xs"
                :data-test="`dev-view-select-${v.id}`"
                @select="selectView(v)"
              >
                <Check class="size-3.5 shrink-0" :class="activeViewId === v.id ? 'opacity-100' : 'opacity-0'" aria-hidden="true" />
                <span class="truncate">{{ v.name }}</span>
              </DropdownMenuItem>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                class="size-6 shrink-0 rounded text-muted-foreground hover:bg-accent hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5"
                :title="t('Скопировать ссылку на вид')"
                :aria-label="t('Скопировать ссылку на вид «{v0}»', { v0: v.name })"
                :data-test="`dev-view-link-${v.id}`"
                @click.stop="copyShareLink(v)"
              >
                <Link2 class="size-3.5" aria-hidden="true" />
              </Button>
              <Button
                v-if="v.canEdit"
                type="button"
                variant="ghost"
                size="icon-xs"
                class="size-6 shrink-0 rounded text-muted-foreground hover:bg-accent hover:text-foreground disabled:pointer-events-auto [&_svg:not(.v5b-glass-icon)]:size-3.5"
                :title="t('Переименовать вид')"
                :aria-label="t('Переименовать вид «{v0}»', { v0: v.name })"
                :disabled="busyId === v.id"
                :data-test="`dev-view-rename-${v.id}`"
                @click.stop="openRenameDialog(v)"
              >
                <Pencil class="size-3.5" aria-hidden="true" />
              </Button>
              <Button
                v-if="v.canShare"
                type="button"
                variant="ghost"
                size="icon-xs"
                class="size-6 shrink-0 rounded text-muted-foreground hover:bg-accent hover:text-foreground disabled:pointer-events-auto [&_svg:not(.v5b-glass-icon)]:size-3.5"
                :title="t('Открыть для проекта')"
                :aria-label="t('Открыть вид «{v0}» для проекта', { v0: v.name })"
                :disabled="busyId === v.id"
                :data-test="`dev-view-share-${v.id}`"
                @click.stop="toggleVisibility(v)"
              >
                <Globe class="size-3.5" aria-hidden="true" />
              </Button>
              <Button
                v-if="v.canEdit"
                type="button"
                variant="ghost"
                size="icon-xs"
                class="size-6 shrink-0 rounded text-muted-foreground hover:bg-accent hover:text-foreground disabled:pointer-events-auto [&_svg:not(.v5b-glass-icon)]:size-3.5"
                :title="t('Убрать в архив')"
                :aria-label="t('Убрать вид «{v0}» в архив', { v0: v.name })"
                :disabled="busyId === v.id"
                :data-test="`dev-view-archive-${v.id}`"
                @click.stop="archiveView(v)"
              >
                <Archive class="size-3.5" aria-hidden="true" />
              </Button>
            </div>
          </template>

          <template v-if="projectViews.length">
            <DropdownMenuSeparator v-if="privateViews.length" />
            <DropdownMenuLabel class="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
              <Users class="size-3" aria-hidden="true" /> {{ t('Виды проекта') }} </DropdownMenuLabel>
            <div
              v-for="v in projectViews"
              :key="v.id"
              class="flex items-center gap-0.5 pr-1"
              :data-test="`dev-view-row-${v.id}`"
            >
              <DropdownMenuItem
                class="min-h-7 min-w-0 flex-1 cursor-pointer gap-1.5 text-xs"
                :data-test="`dev-view-select-${v.id}`"
                @select="selectView(v)"
              >
                <Check class="size-3.5 shrink-0" :class="activeViewId === v.id ? 'opacity-100' : 'opacity-0'" aria-hidden="true" />
                <span class="truncate">{{ v.name }}</span>
              </DropdownMenuItem>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                class="size-6 shrink-0 rounded text-muted-foreground hover:bg-accent hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5"
                :title="t('Скопировать ссылку на вид')"
                :aria-label="t('Скопировать ссылку на вид «{v0}»', { v0: v.name })"
                :data-test="`dev-view-link-${v.id}`"
                @click.stop="copyShareLink(v)"
              >
                <Link2 class="size-3.5" aria-hidden="true" />
              </Button>
              <Button
                v-if="v.canEdit"
                type="button"
                variant="ghost"
                size="icon-xs"
                class="size-6 shrink-0 rounded text-muted-foreground hover:bg-accent hover:text-foreground disabled:pointer-events-auto [&_svg:not(.v5b-glass-icon)]:size-3.5"
                :title="t('Переименовать вид')"
                :aria-label="t('Переименовать вид «{v0}»', { v0: v.name })"
                :disabled="busyId === v.id"
                :data-test="`dev-view-rename-${v.id}`"
                @click.stop="openRenameDialog(v)"
              >
                <Pencil class="size-3.5" aria-hidden="true" />
              </Button>
              <Button
                v-if="v.canShare"
                type="button"
                variant="ghost"
                size="icon-xs"
                class="size-6 shrink-0 rounded text-muted-foreground hover:bg-accent hover:text-foreground disabled:pointer-events-auto [&_svg:not(.v5b-glass-icon)]:size-3.5"
                :title="t('Сделать личным')"
                :aria-label="t('Сделать вид «{v0}» личным', { v0: v.name })"
                :disabled="busyId === v.id"
                :data-test="`dev-view-share-${v.id}`"
                @click.stop="toggleVisibility(v)"
              >
                <Lock class="size-3.5" aria-hidden="true" />
              </Button>
              <Button
                v-if="v.canEdit"
                type="button"
                variant="ghost"
                size="icon-xs"
                class="size-6 shrink-0 rounded text-muted-foreground hover:bg-accent hover:text-foreground disabled:pointer-events-auto [&_svg:not(.v5b-glass-icon)]:size-3.5"
                :title="t('Убрать в архив')"
                :aria-label="t('Убрать вид «{v0}» в архив', { v0: v.name })"
                :disabled="busyId === v.id"
                :data-test="`dev-view-archive-${v.id}`"
                @click.stop="archiveView(v)"
              >
                <Archive class="size-3.5" aria-hidden="true" />
              </Button>
            </div>
          </template>

          <div
            v-if="!privateViews.length && !projectViews.length"
            class="px-2.5 py-2 text-xs text-muted-foreground"
          > {{ t('Сохранённых видов пока нет') }} </div>

          <template v-if="archivedViews.length">
            <DropdownMenuSeparator />
            <Button
              type="button"
              variant="ghost"
              size="xs"
              class="flex h-auto min-h-7 w-full items-center justify-between rounded-sm px-2.5 py-1 text-xs font-normal text-muted-foreground hover:bg-accent hover:text-foreground motion-safe:active:translate-y-0 [&_svg:not(.v5b-glass-icon)]:size-3.5"
              data-test="dev-views-toggle-archive"
              @click.stop="showArchived = !showArchived"
            >
              <span>{{ t('Архив (') }}{{ archivedViews.length }})</span>
              <ChevronDown class="size-3.5 transition-transform" :class="showArchived ? 'rotate-180' : ''" aria-hidden="true" />
            </Button>
            <div v-if="showArchived" class="space-y-0.5 px-1 pb-1" data-test="dev-views-archived-list">
              <div
                v-for="v in archivedViews"
                :key="v.id"
                class="flex items-center gap-1 rounded px-1.5 py-1 text-xs text-muted-foreground"
                :data-test="`dev-view-archived-${v.id}`"
              >
                <span class="min-w-0 flex-1 truncate">{{ v.name }}</span>
                <Button
                  v-if="v.canEdit"
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  class="size-6 shrink-0 rounded text-muted-foreground hover:bg-accent hover:text-foreground disabled:pointer-events-auto [&_svg:not(.v5b-glass-icon)]:size-3.5"
                  :title="t('Восстановить из архива')"
                  :aria-label="t('Восстановить вид «{v0}»', { v0: v.name })"
                  :disabled="busyId === v.id"
                  :data-test="`dev-view-unarchive-${v.id}`"
                  @click.stop="unarchiveView(v)"
                >
                  <ArchiveRestore class="size-3.5" aria-hidden="true" />
                </Button>
              </div>
            </div>
          </template>
        </template>

        <DropdownMenuSeparator />
        <DropdownMenuItem
          v-if="activeView && activeView.canEdit"
          class="min-h-7 cursor-pointer gap-1.5 text-xs"
          data-test="dev-views-overwrite"
          @select="overwriteActiveView"
        >
          <Save class="size-3.5" aria-hidden="true" /> {{ t('Обновить «') }}{{ activeView.name }}»
        </DropdownMenuItem>
        <DropdownMenuItem
          class="min-h-7 cursor-pointer gap-1.5 text-xs font-medium"
          data-test="dev-views-open-save"
          @select="openSaveDialog"
        >
          <Plus class="size-3.5" aria-hidden="true" /> {{ t('Сохранить текущий вид…') }} </DropdownMenuItem>
        <DropdownMenuItem
          v-if="activeView"
          class="min-h-7 cursor-pointer gap-1.5 text-xs text-muted-foreground"
          data-test="dev-views-reset"
          @select="resetView"
        >
          <RotateCcw class="size-3.5" aria-hidden="true" /> {{ t('Сбросить активный вид') }} </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>

    <!-- Сохранить новый вид -->
    <Dialog :open="saveOpen" @update:open="(v) => (saveOpen = v)">
      <DialogContent class="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{{ t('Сохранить свой вид') }}</DialogTitle>
          <DialogDescription> {{ t('Сохранит текущие фильтры, группировку и сортировку. По ссылке на вид каждый увидит только доступные ему задачи.') }} </DialogDescription>
        </DialogHeader>

        <form class="space-y-3" @submit.prevent="submitSave">
          <div class="space-y-1.5">
            <label for="dev-saved-view-name" class="text-xs font-medium text-foreground">{{ t('Название вида') }}</label>
            <Input
              id="dev-saved-view-name"
              v-model="saveName"
              :placeholder="t('Например: Критичные баги без оценки')"
              maxlength="200"
              data-test="dev-view-name-input"
            />
          </div>

          <label v-if="canShareInProject" class="flex min-h-7 cursor-pointer items-center gap-2 text-xs text-foreground">
            <Checkbox
              :model-value="saveForProject"
              data-test="dev-view-project-checkbox"
              @update:model-value="(v) => (saveForProject = v === true)"
            />
            <span>{{ t('Открыть для всех участников проекта') }}</span>
          </label>

          <DialogFooter>
            <Button type="button" variant="ghost" size="default" @click="saveOpen = false">{{ t('Отмена') }}</Button>
            <Button type="submit" variant="default" size="default" :disabled="saving || !saveName.trim()" data-test="dev-view-save-submit">
              {{ saving ? t('Сохраняем…') : t('Сохранить') }}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>

    <!-- Переименовать вид -->
    <Dialog :open="renameTarget !== null" @update:open="(v) => { if (!v) renameTarget = null; }">
      <DialogContent class="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{{ t('Переименовать вид') }}</DialogTitle>
          <DialogDescription>{{ t('Укажите новое название сохранённого вида.') }}</DialogDescription>
        </DialogHeader>

        <form class="space-y-3" @submit.prevent="submitRename">
          <div class="space-y-1.5">
            <label for="dev-saved-view-rename" class="text-xs font-medium text-foreground">{{ t('Название') }}</label>
            <Input
              id="dev-saved-view-rename"
              v-model="renameValue"
              maxlength="200"
              data-test="dev-view-rename-input"
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" size="default" @click="renameTarget = null">{{ t('Отмена') }}</Button>
            <Button type="submit" variant="default" size="default" :disabled="renaming || !renameValue.trim()" data-test="dev-view-rename-submit"> {{ t('Сохранить') }} </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  </div>
</template>
