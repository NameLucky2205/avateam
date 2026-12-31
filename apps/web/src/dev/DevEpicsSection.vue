<script setup lang="ts">
// Эпики внутри релиза разработки (GitLab #414): создание, запуск с проверкой
// ожидаемого результата, привязка задач без смены их проектов и спринтов,
// прогресс (done / total) и перенос незавершённой части в следующий релиз.
import { computed, reactive, ref, watch } from 'vue';
import { api } from '../api';
import type { DevEpicItem, DevEpicStatus } from '../api/dev-epics';
import type { ReleaseListItem, ReleaseTask } from '../api/dev-product-releases';
import type { Person } from '../lib/people';
import {
  ArrowRight, ChevronDown, ChevronRight, Layers, Link2, Loader2, Pencil, Play, Plus, Trash2, X,
} from '@/components/icons';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Progress } from '@/components/ui/progress';
import { Textarea } from '@/components/ui/textarea';
import { toast } from '@/components/ui/sonner';
import { confirmAction } from '@/lib/action-help';
import DevSelect from './DevSelect.vue';
import DevTag from './DevTag.vue';
import type { DevTone } from './dev-tones';
import { t as tr } from '@/i18n';

const props = defineProps<{
  releaseId: number;
  productId?: number;
  releaseClosed?: boolean;
  canEdit?: boolean;
  releaseTasks?: readonly ReleaseTask[];
}>();

const emit = defineEmits<{
  (e: 'open-record', id: number): void;
  (e: 'changed'): void;
  (e: 'loaded', epics: DevEpicItem[]): void;
}>();

const STATUS_META: Record<DevEpicStatus, { label: string; tone: DevTone }> = {
  draft: { label: tr('Черновик'), tone: 'neutral' },
  active: { label: tr('В работе'), tone: 'info' },
  done: { label: tr('Готов'), tone: 'success' },
  archived: { label: tr('Архив'), tone: 'neutral' },
};

const STATUS_OPTIONS: Array<{ value: DevEpicStatus; label: string }> = [
  { value: 'draft', label: tr('Черновик') },
  { value: 'active', label: tr('В работе') },
  { value: 'done', label: tr('Готов') },
  { value: 'archived', label: tr('Архив') },
];

const epics = ref<DevEpicItem[]>([]);
const canManage = ref(false);
const loading = ref(false);
const error = ref('');
const expandedIds = ref<ReadonlySet<number>>(new Set());

const users = ref<Person[]>([]);
const openReleases = ref<ReleaseListItem[]>([]);

const mayManage = computed(() => !props.releaseClosed && (props.canEdit !== false || canManage.value));

let loadGen = 0;
async function load(): Promise<void> {
  if (!api.devEpics?.list) {
    epics.value = [];
    emit('loaded', []);
    return;
  }
  const gen = ++loadGen;
  loading.value = true;
  error.value = '';
  try {
    const res = await api.devEpics.list({ releaseId: props.releaseId });
    if (gen !== loadGen) return;
    epics.value = res.items;
    canManage.value = res.canManage;
    emit('loaded', res.items);
  } catch (e) {
    if (gen === loadGen) {
      error.value = e instanceof Error ? e.message : tr('Не удалось загрузить эпики релиза');
    }
  } finally {
    if (gen === loadGen) loading.value = false;
  }
}

watch(() => props.releaseId, () => {
  expandedIds.value = new Set();
  void load();
}, { immediate: true });

function toggleExpand(id: number): void {
  const next = new Set(expandedIds.value);
  if (!next.delete(id)) next.add(id);
  expandedIds.value = next;
}

async function ensureUsers(): Promise<void> {
  if (users.value.length || !api.users) return;
  try {
    users.value = await api.users();
  } catch {
    users.value = [];
  }
}

const ownerOptions = computed<Array<{ value: number | null; label: string }>>(() => [
  { value: null, label: tr('Не назначен') },
  ...users.value
    .filter((u) => u.status === 'active' && u.kind !== 'agent')
    .map((u) => ({ value: u.id, label: u.name || u.login })),
]);

// --- Создание / редактирование эпика ---
const formOpen = ref(false);
const editingId = ref<number | null>(null);
const saving = ref(false);
const formError = ref('');
const form = reactive<{
  title: string;
  outcomeDescription: string;
  ownerId: number | null;
  status: DevEpicStatus;
}>({
  title: '',
  outcomeDescription: '',
  ownerId: null,
  status: 'draft',
});

function openCreate(): void {
  editingId.value = null;
  form.title = '';
  form.outcomeDescription = '';
  form.ownerId = null;
  form.status = 'draft';
  formError.value = '';
  formOpen.value = true;
  void ensureUsers();
}

function openEdit(epic: DevEpicItem): void {
  editingId.value = epic.id;
  form.title = epic.title;
  form.outcomeDescription = epic.outcomeDescription;
  form.ownerId = epic.ownerId;
  form.status = epic.status;
  formError.value = '';
  formOpen.value = true;
  void ensureUsers();
}

async function submitForm(): Promise<void> {
  if (saving.value || !api.devEpics) return;
  const title = form.title.trim();
  if (!title) {
    formError.value = tr('Укажите название эпика');
    return;
  }
  saving.value = true;
  formError.value = '';
  try {
    if (editingId.value == null) {
      await api.devEpics.create({
        releaseId: props.releaseId,
        projectId: props.productId ?? null,
        title,
        outcomeDescription: form.outcomeDescription.trim(),
        ownerId: form.ownerId,
        status: form.status,
      });
      toast.success(tr('Эпик создан'));
    } else {
      await api.devEpics.update(editingId.value, {
        title,
        outcomeDescription: form.outcomeDescription.trim(),
        ownerId: form.ownerId,
        status: form.status,
      });
      toast.success(tr('Эпик обновлён'));
    }
    formOpen.value = false;
    await load();
    emit('changed');
  } catch (e) {
    formError.value = e instanceof Error ? e.message : tr('Не удалось сохранить эпик');
  } finally {
    saving.value = false;
  }
}

// --- Запуск эпика ---
const launchingId = ref<number | null>(null);
async function launchEpic(epic: DevEpicItem): Promise<void> {
  if (launchingId.value != null || !api.devEpics) return;
  launchingId.value = epic.id;
  try {
    await api.devEpics.launch(epic.id);
    toast.success(tr('Эпик «{v0}» запущен', { v0: epic.title }));
    await load();
    emit('changed');
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Не удалось запустить эпик'));
  } finally {
    launchingId.value = null;
  }
}

// --- Привязка / отвязка задач ---
const bindOpen = ref(false);
const bindEpic = ref<DevEpicItem | null>(null);
const bindQuery = ref('');
const bindSearching = ref(false);
const bindHits = ref<Array<{ id: number; title: string; statusName: string | null }>>([]);
const linkingId = ref<number | null>(null);

const linkedTaskIds = computed(() => new Set(bindEpic.value?.tasks.map((t) => t.id) ?? []));
const unlinkedReleaseTasks = computed(() =>
  (props.releaseTasks ?? []).filter((t) => !linkedTaskIds.value.has(t.id)),
);

function openBindDialog(epic: DevEpicItem): void {
  bindEpic.value = epic;
  bindQuery.value = '';
  bindHits.value = [];
  bindOpen.value = true;
}

let searchTimer: ReturnType<typeof setTimeout> | null = null;
function onBindSearchInput(): void {
  if (searchTimer != null) clearTimeout(searchTimer);
  const q = bindQuery.value.trim();
  if (q.length < 2 || !api.search) {
    bindHits.value = [];
    return;
  }
  searchTimer = setTimeout(async () => {
    bindSearching.value = true;
    try {
      const hits = await api.search(q);
      bindHits.value = hits
        .filter((h) => h.objectTypeKey === 'task' && !linkedTaskIds.value.has(h.id))
        .slice(0, 12)
        .map((h) => ({ id: h.id, title: h.title, statusName: h.statusName }));
    } catch {
      bindHits.value = [];
    } finally {
      bindSearching.value = false;
    }
  }, 200);
}

async function linkTaskToEpic(recordId: number): Promise<void> {
  if (!bindEpic.value || linkingId.value != null || !api.devEpics) return;
  linkingId.value = recordId;
  try {
    const updated = await api.devEpics.linkTasks(bindEpic.value.id, [recordId]);
    bindEpic.value = updated;
    bindHits.value = bindHits.value.filter((h) => h.id !== recordId);
    toast.success(tr('Задача привязана к эпику'));
    await load();
    emit('changed');
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Не удалось привязать задачу'));
  } finally {
    linkingId.value = null;
  }
}

async function unlinkTask(epic: DevEpicItem, recordId: number): Promise<void> {
  if (!api.devEpics) return;
  try {
    await api.devEpics.unlinkTask(epic.id, recordId);
    toast.success(tr('Задача отвязана от эпика'));
    await load();
    emit('changed');
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Не удалось отвязать задачу'));
  }
}

// --- Перенос незавершённого эпика в следующий релиз ---
const carryOpen = ref(false);
const carryEpicTarget = ref<DevEpicItem | null>(null);
const carryTargetReleaseId = ref<number | null>(null);
const carrying = ref(false);
const carryLoadingReleases = ref(false);

const carryReleaseOptions = computed<Array<{ value: number | null; label: string }>>(() => [
  { value: null, label: tr('Выберите следующий релиз…') },
  ...openReleases.value
    .filter((r) => r.id !== props.releaseId && !r.closedAt)
    .map((r) => ({ value: r.id, label: r.version ? `${r.name} (${r.version})` : r.name })),
]);

async function openCarryOver(epic: DevEpicItem): Promise<void> {
  carryEpicTarget.value = epic;
  carryTargetReleaseId.value = null;
  carryOpen.value = true;
  if (!api.devProductReleases?.list) return;
  carryLoadingReleases.value = true;
  try {
    const res = await api.devProductReleases.list(props.productId ?? null);
    openReleases.value = res.items;
    const first = res.items.find((r) => r.id !== props.releaseId && !r.closedAt);
    if (first) carryTargetReleaseId.value = first.id;
  } catch {
    openReleases.value = [];
  } finally {
    carryLoadingReleases.value = false;
  }
}

async function submitCarryOver(): Promise<void> {
  if (!carryEpicTarget.value || carryTargetReleaseId.value == null || carrying.value || !api.devEpics) return;
  carrying.value = true;
  try {
    const res = await api.devEpics.carryOver(carryEpicTarget.value.id, carryTargetReleaseId.value);
    const keptNote = res.keptClosedTaskIds.length
      ? tr(', закрытые остались в текущем релизе: {v0}', { v0: res.keptClosedTaskIds.length })
      : '';
    toast.success(tr('Эпик перенесён (открытых задач: {v0}{v1})', { v0: res.movedTaskIds.length, v1: keptNote }));
    carryOpen.value = false;
    await load();
    emit('changed');
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Не удалось перенести эпик'));
  } finally {
    carrying.value = false;
  }
}

async function removeEpic(epic: DevEpicItem): Promise<void> {
  if (!api.devEpics) return;
  const ok = await confirmAction(tr('Удалить эпик «{v0}»?', { v0: epic.title }), {
    effect: tr('Эпик будет удалён, все связанные задачи останутся в своих проектах и спринтах.'),
    scope: tr('Только группировка эпика.'),
    undo: tr('Восстановить эпик нельзя — можно создать заново.'),
  });
  if (!ok) return;
  try {
    await api.devEpics.remove(epic.id);
    toast.success(tr('Эпик удалён'));
    await load();
    emit('changed');
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Не удалось удалить эпик'));
  }
}
</script>

<template>
  <Card
    v-if="epics.length || mayManage || error"
    role="region"
    class="overflow-hidden text-sm"
    :aria-label="tr('Эпики релиза')"
    data-test="release-epics"
  >
    <header class="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border bg-muted/40 px-3 py-1.5 sm:px-4">
      <div class="flex min-w-0 flex-1 items-center gap-2">
        <Layers class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <h4 class="truncate text-xs font-semibold uppercase tracking-wide text-muted-foreground"> {{ tr('Эпики релиза') }}<template v-if="epics.length"> · {{ epics.length }}</template>
        </h4>
      </div>
      <Button
        v-if="mayManage"
        type="button"
        size="sm"
        variant="outline"
        class="[&_svg:not(.v5b-glass-icon)]:size-3.5"
        data-test="epic-create-btn"
        @click="openCreate"
      >
        <Plus class="size-3.5" aria-hidden="true" /> {{ tr('Новый эпик') }} </Button>
    </header>

    <Banner v-if="error" tone="danger" class="m-4">
      {{ error }}
      <template #actions>
        <Button type="button" size="sm" variant="destructive-soft" @click="load">{{ tr('Повторить') }}</Button>
      </template>
    </Banner>
    <div v-else-if="loading && !epics.length" class="flex items-center gap-2 px-4 py-4 text-xs text-muted-foreground">
      <Loader2 class="size-3.5 animate-spin" aria-hidden="true" /> {{ tr('Загружаем эпики…') }} </div>
    <p v-else-if="!epics.length" class="px-4 py-3 text-xs text-muted-foreground" data-test="epics-empty"> {{ tr('Эпиков пока нет. Объедините связанные задачи разных проектов в эпик, чтобы видеть общий результат и прогресс.') }} </p>

    <ul v-else class="divide-y divide-border">
      <li
        v-for="epic in epics"
        :key="epic.id"
        class="px-3 py-3 sm:px-4"
        :data-test="`epic-item-${epic.id}`"
      >
        <div class="flex flex-wrap items-start gap-x-3 gap-y-2">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            class="mt-0.5 size-6 shrink-0 rounded text-muted-foreground hover:bg-accent hover:text-foreground"
            :aria-expanded="expandedIds.has(epic.id)"
            :aria-label="expandedIds.has(epic.id) ? tr('Свернуть задачи эпика {v0}', { v0: epic.title }) : tr('Показать задачи эпика {v0}', { v0: epic.title })"
            :data-test="`epic-toggle-${epic.id}`"
            @click="toggleExpand(epic.id)"
          >
            <ChevronDown v-if="expandedIds.has(epic.id)" class="size-4" aria-hidden="true" />
            <ChevronRight v-else class="size-4" aria-hidden="true" />
          </Button>

          <div class="min-w-0 flex-1 basis-56">
            <div class="flex flex-wrap items-center gap-2">
              <span class="break-words font-medium text-foreground">{{ epic.title }}</span>
              <DevTag small :tone="STATUS_META[epic.status].tone" :data-test="`epic-status-${epic.id}`">
                {{ STATUS_META[epic.status].label }}
              </DevTag>
              <span v-if="epic.ownerName" class="text-xs text-muted-foreground"> {{ tr('Отв.:') }} {{ epic.ownerName }}
              </span>
            </div>
            <p
              v-if="epic.outcomeDescription"
              class="mt-1 whitespace-pre-line break-words text-xs text-muted-foreground"
            >
              {{ epic.outcomeDescription }}
            </p>
            <p v-else class="mt-1 text-xs text-status-warning-fg"> {{ tr('Ожидаемый результат не заполнен — нужен для запуска эпика') }} </p>

            <div class="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5">
              <div class="flex min-w-36 max-w-56 flex-1 items-center gap-2">
                <Progress
                  class="h-1.5 flex-1 [&>*]:bg-status-success-icon"
                  :model-value="epic.percent"
                  :aria-label="tr('Готово {v0} из {v1}', { v0: epic.doneCount, v1: epic.totalCount })"
                />
                <span class="shrink-0 text-xs tabular-nums text-muted-foreground" :data-test="`epic-progress-${epic.id}`">
                  {{ epic.doneCount }}/{{ epic.totalCount }} ({{ epic.percent }}%)
                </span>
              </div>
              <div v-if="epic.projects.length" class="flex flex-wrap items-center gap-1">
                <DevTag v-for="p in epic.projects" :key="String(p.projectId)" small>
                  {{ p.projectName ?? tr('Без проекта') }} · {{ p.done }}/{{ p.total }}
                </DevTag>
              </div>
            </div>
          </div>

          <div v-if="mayManage" class="flex flex-wrap items-center gap-1.5">
            <Button
              v-if="epic.status === 'draft'"
              type="button"
              size="sm"
              variant="default"
              class="[&_svg:not(.v5b-glass-icon)]:size-3.5"
              :disabled="launchingId === epic.id"
              :data-test="`epic-launch-${epic.id}`"
              @click="launchEpic(epic)"
            >
              <Play class="size-3.5" aria-hidden="true" /> {{ tr('Запустить') }} </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              class="[&_svg:not(.v5b-glass-icon)]:size-3.5"
              :data-test="`epic-bind-${epic.id}`"
              @click="openBindDialog(epic)"
            >
              <Link2 class="size-3.5" aria-hidden="true" /> {{ tr('Задачи') }} </Button>
            <Button
              v-if="epic.status !== 'done' && epic.status !== 'archived'"
              type="button"
              size="sm"
              variant="outline"
              class="[&_svg:not(.v5b-glass-icon)]:size-3.5"
              :data-test="`epic-carry-${epic.id}`"
              @click="openCarryOver(epic)"
            >
              <ArrowRight class="size-3.5" aria-hidden="true" /> {{ tr('Перенести') }} </Button>
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              class="[&_svg:not(.v5b-glass-icon)]:size-3.5"
              :aria-label="tr('Редактировать эпик')"
              :title="tr('Редактировать эпик')"
              :data-test="`epic-edit-${epic.id}`"
              @click="openEdit(epic)"
            >
              <Pencil class="size-3.5" aria-hidden="true" />
            </Button>
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              class="text-muted-foreground hover:text-destructive [&_svg:not(.v5b-glass-icon)]:size-3.5"
              :aria-label="tr('Удалить эпик')"
              :title="tr('Удалить эпик')"
              :data-test="`epic-delete-${epic.id}`"
              @click="removeEpic(epic)"
            >
              <Trash2 class="size-3.5" aria-hidden="true" />
            </Button>
          </div>
        </div>

        <div
          v-if="expandedIds.has(epic.id)"
          class="mt-3 rounded-md border border-border bg-muted/20"
          :data-test="`epic-tasks-${epic.id}`"
        >
          <p v-if="!epic.tasks.length" class="px-3 py-2.5 text-xs text-muted-foreground"> {{ tr('К эпику пока не привязано ни одной задачи. Задачи останутся в своих проектах и спринтах.') }} </p>
          <ul v-else class="divide-y divide-border">
            <li
              v-for="task in epic.tasks"
              :key="task.id"
              class="flex flex-wrap items-center gap-2 px-3 py-2 text-xs"
            >
              <Button
                type="button"
                variant="link"
                size="xs"
                class="block h-auto min-w-0 flex-1 truncate p-0 text-left text-xs font-medium text-foreground hover:text-primary"
                :class="task.closed && 'text-muted-foreground line-through'"
                :data-test="`epic-task-open-${task.id}`"
                @click="emit('open-record', task.id)"
              >
                <span class="mr-1.5 tabular-nums text-muted-foreground">{{ task.key }}</span>{{ task.title }}
              </Button>
              <DevTag v-if="task.projectName" small>{{ task.projectName }}</DevTag>
              <DevTag v-if="task.sprintName" small tone="info">{{ task.sprintName }}</DevTag>
              <DevTag small :tone="task.closed ? 'success' : 'neutral'">{{ task.statusName ?? (task.closed ? tr('Закрыта') : tr('Открыта')) }}</DevTag>
              <Button
                v-if="mayManage"
                type="button"
                variant="ghost"
                size="icon-xs"
                class="size-6 shrink-0 rounded text-muted-foreground hover:bg-[var(--v5b-destructive-soft-bg)] hover:text-[var(--v5b-destructive-soft-fg)] [&_svg:not(.v5b-glass-icon)]:size-3.5"
                :title="tr('Отвязать задачу от эпика')"
                :aria-label="tr('Отвязать задачу {v0}', { v0: task.key })"
                :data-test="`epic-unlink-${task.id}`"
                @click="unlinkTask(epic, task.id)"
              >
                <X class="size-3.5" aria-hidden="true" />
              </Button>
            </li>
          </ul>
        </div>
      </li>
    </ul>

    <!-- Диалог создания / редактирования эпика -->
    <Dialog v-model:open="formOpen">
      <DialogContent class="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{{ editingId == null ? tr('Новый эпик релиза') : tr('Редактировать эпик') }}</DialogTitle>
        </DialogHeader>
        <form class="grid gap-3 text-sm" @submit.prevent="submitForm">
          <Banner v-if="formError" tone="danger">{{ formError }}</Banner>
          <label class="grid gap-1 text-xs text-muted-foreground">
            {{ tr('Название эпика') }}
            <Input
              v-model="form.title"
              maxlength="300"
              :placeholder="tr('Например: Единый вход и права на уровне релизов')"
              class="text-sm text-foreground"
              data-test="epic-title-input"
            />
          </label>
          <label class="grid gap-1 text-xs text-muted-foreground"> {{ tr('Ожидаемый результат (обязателен для запуска)') }} <Textarea
              v-model="form.outcomeDescription"
              rows="3"
              maxlength="4000"
              :placeholder="tr('Что именно изменится для пользователей или бизнеса после завершения эпика')"
              class="text-sm text-foreground"
              data-test="epic-outcome-input"
            />
          </label>
          <div class="grid gap-3 sm:grid-cols-2">
            <div class="grid gap-1 text-xs text-muted-foreground">
              <span>{{ tr('Ответственный') }}</span>
              <DevSelect
                v-model="form.ownerId"
                :options="ownerOptions"
                :aria-label="tr('Ответственный за эпик')"
                class="h-9"
                data-test="epic-owner-select"
              />
            </div>
            <div class="grid gap-1 text-xs text-muted-foreground">
              <span>{{ tr('Статус') }}</span>
              <DevSelect
                v-model="form.status"
                :options="STATUS_OPTIONS"
                :aria-label="tr('Статус эпика')"
                class="h-9"
                data-test="epic-status-select"
              />
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" size="default" :disabled="saving" @click="formOpen = false">{{ tr('Отмена') }}</Button>
            <Button type="submit" variant="default" size="default" :disabled="saving || !form.title.trim()" data-test="epic-submit-btn">
              {{ saving ? tr('Сохраняем…') : (editingId == null ? tr('Создать эпик') : tr('Сохранить')) }}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>

    <!-- Диалог привязки задач -->
    <Dialog v-model:open="bindOpen">
      <DialogContent class="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{{ tr('Привязать задачи к эпику «') }}{{ bindEpic?.title }}»</DialogTitle>
        </DialogHeader>
        <div class="grid gap-3 text-sm">
          <p class="text-xs text-muted-foreground"> {{ tr('Задачи остаются в своих проектах и спринтах — эпик лишь объединяет их в общую поставку.') }} </p>
          <label class="grid gap-1 text-xs text-muted-foreground"> {{ tr('Поиск задачи по названию или номеру') }} <Input
              v-model="bindQuery"
              :placeholder="tr('Введите от 2 символов…')"
              class="text-sm text-foreground"
              data-test="epic-bind-search"
              @input="onBindSearchInput"
            />
          </label>
          <div v-if="bindSearching" class="flex items-center gap-2 text-xs text-muted-foreground">
            <Loader2 class="size-3.5 animate-spin" aria-hidden="true" /> {{ tr('Ищем задачи…') }} </div>
          <ul v-else-if="bindHits.length" class="max-h-48 divide-y divide-border overflow-y-auto rounded-md border border-border">
            <li v-for="hit in bindHits" :key="hit.id" class="flex items-center gap-2 px-3 py-2 text-xs">
              <span class="min-w-0 flex-1 truncate">#{{ hit.id }} {{ hit.title }}</span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                :disabled="linkingId === hit.id"
                :data-test="`epic-bind-pick-${hit.id}`"
                @click="linkTaskToEpic(hit.id)"
              >{{ tr('Привязать') }}</Button>
            </li>
          </ul>

          <div v-if="unlinkedReleaseTasks.length" class="grid gap-1.5">
            <p class="text-xs font-medium text-muted-foreground">{{ tr('Задачи текущего релиза без этого эпика') }}</p>
            <ul class="max-h-48 divide-y divide-border overflow-y-auto rounded-md border border-border">
              <li v-for="t in unlinkedReleaseTasks.slice(0, 20)" :key="t.id" class="flex items-center gap-2 px-3 py-2 text-xs">
                <span class="min-w-0 flex-1 truncate">
                  <span class="mr-1 tabular-nums text-muted-foreground">{{ t.key }}</span>{{ t.title }}
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  :disabled="linkingId === t.id"
                  :data-test="`epic-bind-release-task-${t.id}`"
                  @click="linkTaskToEpic(t.id)"
                >{{ tr('Привязать') }}</Button>
              </li>
            </ul>
          </div>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" size="default" @click="bindOpen = false">{{ tr('Готово') }}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <!-- Диалог переноса эпика в следующий релиз -->
    <Dialog v-model:open="carryOpen">
      <DialogContent class="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{{ tr('Перенести эпик «') }}{{ carryEpicTarget?.title }}»</DialogTitle>
        </DialogHeader>
        <div class="grid gap-3 text-sm">
          <p class="text-xs text-muted-foreground"> {{ tr('Эпик и только открытые задачи переедут в выбранный релиз. Закрытые задачи останутся в текущем релизе.') }} </p>
          <div v-if="carryLoadingReleases" class="flex items-center gap-2 text-xs text-muted-foreground">
            <Loader2 class="size-3.5 animate-spin" aria-hidden="true" /> {{ tr('Загружаем доступные релизы…') }} </div>
          <div v-else class="grid gap-1 text-xs text-muted-foreground">
            <span>{{ tr('Целевой релиз') }}</span>
            <DevSelect
              v-model="carryTargetReleaseId"
              :options="carryReleaseOptions"
              :aria-label="tr('Целевой релиз для переноса')"
              class="h-9"
              data-test="epic-carry-select"
            />
          </div>
        </div>
        <DialogFooter>
          <Button type="button" variant="ghost" size="default" :disabled="carrying" @click="carryOpen = false">{{ tr('Отмена') }}</Button>
          <Button
            type="button"
            variant="default"
            size="default"
            :disabled="carrying || carryTargetReleaseId == null"
            data-test="epic-carry-submit"
            @click="submitCarryOver"
          >
            {{ carrying ? tr('Переносим…') : tr('Перенести эпик') }}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </Card>
</template>
