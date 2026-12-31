<script setup lang="ts">
/*
 * Сохранённые виды доски «Разработки» (GitLab #154).
 *
 * Личные и общие виды сохраняют фильтры доски, включая нескольких исполнителей,
 * блокировки, просрочку, метки Git и поля задачи.
 */
import { computed, ref, watch } from 'vue';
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
import { Bookmark, Check, ChevronDown, Globe, Lock, Plus, Trash2, Users } from '@/components/icons';
import {
  boardViewsApi,
  normalizeBoardViewFilters,
  type BoardSavedView,
  type BoardViewFilters,
} from '../api/views';
import { t } from '@/i18n';

const props = defineProps<{
  boardId: number | null;
  filters: Partial<BoardViewFilters>;
}>();

const emit = defineEmits<{
  (e: 'apply', filters: BoardViewFilters): void;
}>();

const views = ref<BoardSavedView[]>([]);
const loading = ref(false);
const activeViewId = ref<number | null>(null);
const saveOpen = ref(false);
const saveName = ref('');
const saveShared = ref(false);
const saving = ref(false);
const busyId = ref<number | null>(null);
let loadSeq = 0;

const personalViews = computed(() => views.value.filter((v) => !v.isShared));
const sharedViews = computed(() => views.value.filter((v) => v.isShared === true));
const activeView = computed(() => views.value.find((v) => v.id === activeViewId.value) ?? null);

async function load(boardId: number | null): Promise<void> {
  const seq = ++loadSeq;
  activeViewId.value = null;
  if (boardId == null) {
    views.value = [];
    loading.value = false;
    return;
  }
  loading.value = true;
  try {
    const list = await boardViewsApi.list(boardId);
    if (seq === loadSeq) views.value = list;
  } catch (e) {
    if (seq === loadSeq) {
      views.value = [];
      toast.error(e instanceof Error ? e.message : t('Не удалось загрузить сохранённые виды'));
    }
  } finally {
    if (seq === loadSeq) loading.value = false;
  }
}

watch(() => props.boardId, (id) => { void load(id); }, { immediate: true });

function selectView(view: BoardSavedView): void {
  activeViewId.value = view.id;
  emit('apply', normalizeBoardViewFilters(view.conditions));
}

function openSaveDialog(): void {
  saveName.value = '';
  saveShared.value = false;
  saveOpen.value = true;
}

async function saveView(): Promise<void> {
  if (props.boardId == null || saving.value) return;
  const name = saveName.value.trim();
  if (!name) {
    toast.error(t('Укажите название вида'));
    return;
  }
  saving.value = true;
  try {
    const created = await boardViewsApi.create(props.boardId, {
      name,
      filters: props.filters,
      isShared: saveShared.value,
    });
    views.value = [...views.value, created];
    activeViewId.value = created.id;
    saveOpen.value = false;
    toast.success(created.isShared ? t('Общий вид «{v0}» сохранён', { v0: created.name }) : t('Вид «{v0}» сохранён', { v0: created.name }));
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось сохранить вид'));
  } finally {
    saving.value = false;
  }
}

async function toggleShare(view: BoardSavedView): Promise<void> {
  if (busyId.value != null) return;
  busyId.value = view.id;
  try {
    const nextShared = !view.isShared;
    const updated = await boardViewsApi.update(view.id, { isShared: nextShared });
    views.value = views.value.map((v) => (v.id === view.id ? updated : v));
    toast.success(nextShared ? t('Вид «{v0}» открыт для команды', { v0: view.name }) : t('Вид «{v0}» стал личным', { v0: view.name }));
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось изменить доступ к виду'));
  } finally {
    busyId.value = null;
  }
}

async function removeView(view: BoardSavedView): Promise<void> {
  if (busyId.value != null) return;
  const ok = await confirmAction(
    view.isShared
      ? t('Удалить общий вид «{v0}» для всей команды?', { v0: view.name })
      : t('Удалить сохранённый вид «{v0}»?', { v0: view.name }),
    view.isShared
      ? {
          effect: t('Общий вид исчезнет из списка видов доски у всех участников.'),
          scope: t('Все участники этой доски потеряют доступ к набору фильтров.'),
          undo: t('Восстановления нет — вид придётся настроить и сохранить заново.'),
        }
      : {
          effect: t('Сохранённый вид исчезнет из вашего списка видов доски.'),
          scope: t('Только ваш личный набор фильтров на этой доске.'),
          undo: t('Восстановления нет — вид придётся сохранить заново.'),
        },
  );
  if (!ok) return;
  busyId.value = view.id;
  try {
    await boardViewsApi.remove(view.id);
    views.value = views.value.filter((v) => v.id !== view.id);
    if (activeViewId.value === view.id) activeViewId.value = null;
    toast.success(t('Вид «{v0}» удалён', { v0: view.name }));
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось удалить вид'));
  } finally {
    busyId.value = null;
  }
}
</script>

<template>
  <div class="inline-flex items-center" data-test="board-saved-views">
    <DropdownMenu>
      <DropdownMenuTrigger as-child>
        <Button
          type="button"
          variant="outline"
          size="sm"
          class="gap-1.5 px-2.5 text-xs font-normal [&_svg:not(.v5b-glass-icon)]:size-3.5"
          :disabled="boardId == null"
          data-test="board-views-trigger"
        >
          <Bookmark class="size-3.5 shrink-0" />
          <span class="max-w-36 truncate">{{ activeView ? activeView.name : t('Виды') }}</span>
          <ChevronDown class="!size-3 shrink-0 opacity-60" />
        </Button>
      </DropdownMenuTrigger>

      <DropdownMenuContent align="start" class="w-64">
        <div v-if="loading" class="px-2 py-2 text-xs text-muted-foreground">{{ t('Загрузка видов…') }}</div>

        <template v-else>
          <template v-if="personalViews.length">
            <DropdownMenuLabel class="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
              <Lock class="size-3" /> {{ t('Личные виды') }} </DropdownMenuLabel>
            <div
              v-for="v in personalViews"
              :key="v.id"
              class="flex items-center gap-1 pr-1"
              :data-test="`board-view-row-${v.id}`"
            >
              <DropdownMenuItem
                class="min-w-0 flex-1 cursor-pointer gap-1.5"
                :data-test="`board-view-select-${v.id}`"
                @select="selectView(v)"
              >
                <Check class="size-3.5 shrink-0" :class="activeViewId === v.id ? 'opacity-100' : 'opacity-0'" />
                <span class="truncate">{{ v.name }}</span>
              </DropdownMenuItem>
              <Button
                v-if="v.canDelete !== false"
                type="button"
                variant="ghost"
                size="icon-xs"
                class="size-6 shrink-0 rounded text-muted-foreground hover:bg-accent hover:text-foreground disabled:pointer-events-auto [&_svg:not(.v5b-glass-icon)]:size-3.5"
                :title="t('Сделать общим для команды')"
                :aria-label="t('Сделать вид «{v0}» общим для команды', { v0: v.name })"
                :disabled="busyId === v.id"
                :data-test="`board-view-share-${v.id}`"
                @click.stop="toggleShare(v)"
              >
                <Globe class="size-3.5" aria-hidden="true" />
              </Button>
              <Button
                v-if="v.canDelete !== false"
                type="button"
                variant="ghost"
                size="icon-xs"
                class="size-6 shrink-0 rounded text-muted-foreground hover:bg-[var(--v5b-destructive-soft-bg)] hover:text-[var(--v5b-destructive-soft-fg)] disabled:pointer-events-auto [&_svg:not(.v5b-glass-icon)]:size-3.5"
                :title="t('Удалить вид')"
                :aria-label="t('Удалить вид «{v0}»', { v0: v.name })"
                :disabled="busyId === v.id"
                :data-test="`board-view-delete-${v.id}`"
                @click.stop="removeView(v)"
              >
                <Trash2 class="size-3.5" aria-hidden="true" />
              </Button>
            </div>
          </template>

          <template v-if="sharedViews.length">
            <DropdownMenuSeparator v-if="personalViews.length" />
            <DropdownMenuLabel class="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
              <Users class="size-3" /> {{ t('Общие виды') }} </DropdownMenuLabel>
            <div
              v-for="v in sharedViews"
              :key="v.id"
              class="flex items-center gap-1 pr-1"
              :data-test="`board-view-row-${v.id}`"
            >
              <DropdownMenuItem
                class="min-w-0 flex-1 cursor-pointer gap-1.5"
                :data-test="`board-view-select-${v.id}`"
                @select="selectView(v)"
              >
                <Check class="size-3.5 shrink-0" :class="activeViewId === v.id ? 'opacity-100' : 'opacity-0'" />
                <span class="truncate">{{ v.name }}</span>
              </DropdownMenuItem>
              <Button
                v-if="v.canDelete === true"
                type="button"
                variant="ghost"
                size="icon-xs"
                class="size-6 shrink-0 rounded text-muted-foreground hover:bg-accent hover:text-foreground disabled:pointer-events-auto [&_svg:not(.v5b-glass-icon)]:size-3.5"
                :title="t('Сделать личным')"
                :aria-label="t('Сделать вид «{v0}» личным', { v0: v.name })"
                :disabled="busyId === v.id"
                :data-test="`board-view-share-${v.id}`"
                @click.stop="toggleShare(v)"
              >
                <Lock class="size-3.5" aria-hidden="true" />
              </Button>
              <Button
                v-if="v.canDelete === true"
                type="button"
                variant="ghost"
                size="icon-xs"
                class="size-6 shrink-0 rounded text-muted-foreground hover:bg-[var(--v5b-destructive-soft-bg)] hover:text-[var(--v5b-destructive-soft-fg)] disabled:pointer-events-auto [&_svg:not(.v5b-glass-icon)]:size-3.5"
                :title="t('Удалить вид')"
                :aria-label="t('Удалить вид «{v0}»', { v0: v.name })"
                :disabled="busyId === v.id"
                :data-test="`board-view-delete-${v.id}`"
                @click.stop="removeView(v)"
              >
                <Trash2 class="size-3.5" aria-hidden="true" />
              </Button>
            </div>
          </template>

          <div
            v-if="!personalViews.length && !sharedViews.length"
            class="px-2 py-2 text-xs text-muted-foreground"
          > {{ t('Сохранённых видов пока нет') }} </div>
        </template>

        <DropdownMenuSeparator />
        <DropdownMenuItem
          class="cursor-pointer gap-1.5 font-medium"
          data-test="board-views-open-save"
          @select="openSaveDialog"
        >
          <Plus class="size-3.5" /> {{ t('Сохранить текущий вид…') }} </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>

    <Dialog :open="saveOpen" @update:open="(v) => (saveOpen = v)">
      <DialogContent class="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{{ t('Сохранить вид доски') }}</DialogTitle>
          <DialogDescription> {{ t('Сохранит текущие фильтры (исполнитель, серьёзность, компонент, окружение, поиск).') }} </DialogDescription>
        </DialogHeader>

        <form class="space-y-3" @submit.prevent="saveView">
          <div class="space-y-1.5">
            <label for="board-view-name" class="text-xs font-medium text-foreground">{{ t('Название вида') }}</label>
            <Input
              id="board-view-name"
              v-model="saveName"
              :placeholder="t('Например: Мои срочные задачи')"
              maxlength="200"
              data-test="board-view-name-input"
            />
          </div>

          <label class="flex min-h-7 cursor-pointer items-center gap-2 text-xs text-foreground">
            <Checkbox
              :model-value="saveShared"
              :aria-label="t('Общий вид (виден всем участникам этой доски)')"
              data-test="board-view-shared-checkbox"
              @update:model-value="(v) => (saveShared = v === true)"
            />
            <span>{{ t('Общий вид (виден всем участникам этой доски)') }}</span>
          </label>

          <DialogFooter>
            <Button type="button" variant="ghost" size="default" @click="saveOpen = false">{{ t('Отмена') }}</Button>
            <Button type="submit" variant="default" size="default" :disabled="saving || !saveName.trim()" data-test="board-view-save-submit"> {{ t('Сохранить') }} </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  </div>
</template>
