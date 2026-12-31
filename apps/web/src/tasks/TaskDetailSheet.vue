<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { api, type RecordRights } from '../api';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { toast } from '@/components/ui/sonner';
import { partialLoad } from '@/lib/partial-load';
import { CalendarDays, Flag, Tag as TagIcon, X, Check, Loader2, ExternalLink, Clock } from '@/components/icons';
import { PRIORITIES, priorityOf, tagsOf, tagColor, isSomeday, type TaskRow, type TaskStatus } from './task-meta';
import { dateOnlyInputValue, isSystemAction, isValidDateInput, systemActionText, toDateInput } from '../records/record-detail';
import { createLatestGuard } from '../lib/latest';
import type { Person } from '../lib/people';
import PersonPickMenu from '../records/PersonPickMenu.vue';
import { useTaskTransition } from '../records/task-transition';
import { isTaskReturnReason, taskReturnReasonLabel } from '@avateam/shared';
import DevBlockedMoveDialog from '../dev/DevBlockedMoveDialog.vue';
import DevReturnReasonDialog from '../dev/DevReturnReasonDialog.vue';
import { withReturnReasonPrompt } from '../records/return-reason-prompt';
import { confirmBlockedClose, isCompletingStatus } from '../dev/board-cards';
import { pickableStatuses } from '../records/status-pick';
import { currentUser } from '../auth';
import RecordPresence from '../records/RecordPresence.vue';
import { useMediaQuery } from '@/composables/useMediaQuery';
import { t as tr, intlLocale } from '@/i18n';

const narrowScreen = useMediaQuery('(max-width: 767px)');

const props = defineProps<{ open: boolean; taskId: number | null; statuses: TaskStatus[] }>();
const emit = defineEmits<{
  (e: 'update:open', v: boolean): void;
  (e: 'updated'): void;
  (e: 'open-full', id: number): void;
}>();

type FeedAction = {
  id: number; type: string; text: string | null; createdAt: string;
  payload?: Record<string, unknown> | null; authorName?: string | null; isDeleted?: boolean | null;
};
type FullTask = TaskRow & { actions?: FeedAction[]; rights?: RecordRights };

/**
 * Строка ленты: кто и что сделал. Служебные действия показывались кодом
 * («field_change 16.10.2026») — без автора и значений (жучок №103).
 */
function feedLine(a: FeedAction): string {
  const who = a.authorName?.trim() || tr('Система');
  if (!isSystemAction(a as Parameters<typeof isSystemAction>[0])) return a.text?.trim() || '';
  const naming = {
    status: (_id: number | null, key: string | null) => props.statuses.find((s) => key != null && s.key === key)?.name ?? null,
    field: (key: string) => key,
  };
  return `${who} ${systemActionText(a as Parameters<typeof systemActionText>[0], naming)}`;
}
const task = ref<FullTask | null>(null);
/**
 * Лента без удалённых комментариев: у них нет текста, и строка выглядела как
 * «Без текста» (жучок №116, п. 6).
 */
const feed = computed<FeedAction[]>(() => (task.value?.actions ?? []).filter((a) => !a.isDeleted));
const titleDraft = ref('');
const newTag = ref('');
const tagSaving = ref(false);
// Сотрудники для назначения исполнителя — грузим один раз при первом открытии.
const staff = ref<Person[]>([]);

const openProxy = computed({
  get: () => props.open,
  set: (v: boolean) => emit('update:open', v),
});

/*
 * Загрузка карточки.
 *
 * Было (аудит QA 16.10.2026, M12):
 *  - быстро открыл A, затем B — поздний ответ по A ложился поверх B, и правки
 *    уходили в A;
 *  - грузили только при смене id: закрыл задачу, открыл ту же снова — видел
 *    данные часовой давности, хотя её успели поменять в другом месте.
 * Стало: билет на каждую загрузку, опоздавший ответ отбрасывается; грузим при
 * каждом открытии, а не только при смене id.
 */
const loadGuard = createLatestGuard();
const loadError = ref('');

async function loadTask(id: number): Promise<void> {
  const ticket = loadGuard.begin();
  loadError.value = '';
  try {
    const rec = await api.record(id);
    if (!loadGuard.isCurrent(ticket)) return;
    task.value = rec;
    titleDraft.value = rec.title ?? '';
    if (!staff.value.length) {
      // Без сотрудников пустой выбор исполнителя читался как «назначить некого».
      const parts = partialLoad();
      staff.value = await parts.part(api.users(), [] as Person[], tr('список сотрудников'));
      const partsMessage = parts.message();
      if (partsMessage) toast.error(partsMessage, { id: 'task-sheet-staff' });
    }
  } catch (e) {
    if (!loadGuard.isCurrent(ticket)) return;
    const msg = e instanceof Error ? e.message : tr('Не удалось открыть задачу');
    // Карточка уже на экране — хватит тоста; пустой — объясняем прямо в ней.
    if (task.value?.id === id) toast.error(msg);
    else loadError.value = msg;
  }
}

function retryLoad(): void {
  if (props.taskId != null) void loadTask(props.taskId);
}

watch(() => [props.open, props.taskId] as const, ([open, id]) => {
  if (id == null) { loadGuard.invalidate(); task.value = null; newTag.value = ''; return; }
  // Чужую карточку под заголовком новой не держим: правки ушли бы не туда.
  if (task.value && task.value.id !== id) { task.value = null; newTag.value = ''; }
  if (open) void loadTask(id);
}, { immediate: true });

/**
 * Перечитать карточку после правки. Билет не новый: перечитка не отменяет
 * загрузку в полёте, но и не затирает другую задачу, если её успели открыть.
 * Ошибка перечитывания обрабатывается отдельно от сохранения (#694): уже
 * принятые сервером правки не откатываются.
 */
async function reloadTask(id: number): Promise<boolean> {
  const ticket = loadGuard.peek();
  try {
    const rec = await api.record(id);
    if (loadGuard.isCurrent(ticket) && task.value?.id === id) task.value = rec;
    return true;
  } catch (e) {
    if (loadGuard.isCurrent(ticket) && task.value?.id === id) {
      const detail = e instanceof Error && e.message.trim() ? `: ${e.message.trim()}` : '';
      toast.error(tr('Изменения сохранены, но не удалось обновить карточку') + detail);
    }
    return false;
  }
}

/**
 * Применить к локальной карточке результат успешной правки до перечитывания,
 * чтобы сбой последующего GET не оставлял форму в устаревшем состоянии (#694).
 */
function applyPatchedTask(
  id: number,
  updated: unknown,
  body: Record<string, unknown>,
  ticket: number,
): void {
  if (!loadGuard.isCurrent(ticket) || !task.value || task.value.id !== id) return;
  const rec = updated && typeof updated === 'object' ? (updated as Partial<FullTask>) : null;
  if (rec && rec.id === id) {
    task.value = {
      ...task.value,
      ...rec,
      actions: rec.actions ?? task.value.actions,
      rights: rec.rights ?? task.value.rights,
      assignees: rec.assignees ?? task.value.assignees,
    };
    return;
  }
  const nextData = body.data && typeof body.data === 'object'
    ? { ...(task.value.data ?? {}), ...(body.data as Record<string, unknown>) }
    : task.value.data;
  task.value = {
    ...task.value,
    ...(typeof body.title === 'string' ? { title: body.title } : {}),
    ...('dueAt' in body ? { dueAt: (body.dueAt as string | null) ?? null } : {}),
    ...(typeof body.statusKey === 'string' ? { statusKey: body.statusKey } : {}),
    data: nextData,
  };
}

// ── статусы: начальный / завершающий ──
const doneStatusKey = computed(() => props.statuses.find((s) => !s.active)?.key ?? null);
const initialStatusKey = computed(() =>
  props.statuses.find((s) => s.is_initial)?.key ?? props.statuses.find((s) => s.active)?.key ?? null);
const isDone = computed(() => {
  const s = props.statuses.find((x) => x.key === task.value?.statusKey);
  return s ? !s.active : false;
});

const prio = computed(() => priorityOf(task.value ?? { data: {} }));
const someday = computed(() => (task.value ? isSomeday(task.value) : false));
/** Задача «Разработки»: там срок не обязателен (решение владельца продукта). */
const isDev = computed(() => (task.value?.data as Record<string, unknown> | undefined)?._dev === true);
const tags = computed(() => (task.value ? tagsOf(task.value) : []));
const taskAssignees = computed(() =>
  task.value?.assignees.filter((a) => !a.role || a.role === 'assignee') ?? [],
);

/** Сохранить поля; true — если сервер принял. Ошибку показывает сама. */
async function patch(body: Record<string, unknown>): Promise<boolean> {
  const id = task.value?.id;
  if (id == null || !mayEdit.value) return false;
  const ticket = loadGuard.peek();
  let updated: unknown;
  try {
    updated = await api.updateRecord(id, body);
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Не удалось сохранить задачу'));
    return false;
  }
  applyPatchedTask(id, updated, body, ticket);
  await reloadTask(id);
  emit('updated');
  return true;
}

async function toggleSomeday(): Promise<void> {
  if (!task.value || !mayEdit.value) return;
  const next = !someday.value;
  if (await patch({ data: { someday: next } })) {
    toast.success(next ? tr('Отложено в «Когда-нибудь»') : tr('Возвращено в работу'));
  }
}

function openFullCard(): void {
  if (!task.value) return;
  const id = task.value.id;
  emit('update:open', false);
  emit('open-full', id);
}

/*
 * Название сохраняется по уходу из поля.
 *
 * Было (аудит QA 16.10.2026, M11): «Название обновлено» показывалось и после
 * ошибки; Enter сохранял, а следом blur сохранял ещё раз; пустое название
 * уходило на сервер. Стало: Enter лишь снимает фокус (сохраняет blur, один
 * раз), повторный вызов во время сохранения игнорируется, пустое — отказ с
 * объяснением и возврат прежнего текста, ошибка — тоже возврат.
 */
let titleSaving = false;
async function saveTitle() {
  const current = task.value;
  if (!current || titleSaving) return;
  const t = titleDraft.value.trim();
  if (t === (current.title ?? '')) return;
  if (!t) {
    toast.error(tr('У задачи должно быть название'));
    titleDraft.value = current.title ?? '';
    return;
  }
  titleSaving = true;
  try {
    if (await patch({ title: t })) toast.success(tr('Название обновлено'));
    else if (task.value?.id === current.id) titleDraft.value = task.value.title ?? '';
  } finally {
    titleSaving = false;
  }
}

async function setPriority(level: number | null) {
  await patch({ data: { priority: prio.value === level ? null : level } });
}

async function addTag() {
  if (tagSaving.value || !mayEdit.value) return;
  const raw = newTag.value;
  const t = raw.trim().replace(/^#/, '');
  if (!t || tags.value.includes(t)) { newTag.value = ''; return; }
  const targetId = task.value?.id;
  tagSaving.value = true;
  try {
    const ok = await patch({ data: { tags: [...tags.value, t] } });
    // Очищаем поле только после успешного сохранения и только если пользователь
    // не начал печатать другой текст (#693).
    if (ok && task.value?.id === targetId && newTag.value === raw) newTag.value = '';
  } finally {
    tagSaving.value = false;
  }
}
async function removeTag(t: string) {
  await patch({ data: { tags: tags.value.filter((x) => x !== t) } });
}

async function setDueFromInput(v: string, input?: HTMLInputElement) {
  const prev = toDateInput(task.value?.dueAt ?? null);
  const dueAt = dateOnlyInputValue(v);
  if (v.trim() && !dueAt) {
    if (input) input.value = prev;
    return;
  }
  const ok = await patch({ dueAt });
  if (!ok && input) input.value = prev;
}
function onDueChange(e: Event) {
  const input = e.target as HTMLInputElement;
  const raw = input.value.trim();
  if (!raw || !isValidDateInput(raw)) return;
  const prev = toDateInput(task.value?.dueAt ?? null);
  if (raw === prev) return;
  void setDueFromInput(raw, input);
}
function onDueBlur(e: Event) {
  const input = e.target as HTMLInputElement;
  const raw = input.value.trim();
  const prev = toDateInput(task.value?.dueAt ?? null);
  if (!raw) {
    if (input.validity?.badInput) {
      input.value = prev;
      return;
    }
    if (prev !== '') void setDueFromInput('', input);
    return;
  }
  if (!isValidDateInput(raw)) {
    input.value = prev;
    return;
  }
  if (raw !== prev) void setDueFromInput(raw, input);
}
/*
 * Исполнителя назначают прямо здесь.
 *
 * Панель показывала исполнителей текстом и только если они уже есть, а в
 * списках полно задач «без исполнителя» — починить их было нечем, хотя правило
 * требует исполнителя у каждой задачи.
 */
async function addAssignee(userId: number): Promise<void> {
  if (!task.value || !userId) return;
  const id = task.value.id;
  const ticket = loadGuard.peek();
  try {
    const nextAssignees = await api.addAssignee(id, userId);
    if (loadGuard.isCurrent(ticket) && task.value?.id === id && Array.isArray(nextAssignees)) {
      task.value = { ...task.value, assignees: nextAssignees };
    }
  } catch (e) {
    toast.error((e as Error).message);
    return;
  }
  await reloadTask(id);
  emit('updated');
}

async function removeAssignee(userId: number): Promise<void> {
  if (!task.value) return;
  const id = task.value.id;
  const ticket = loadGuard.peek();
  try {
    const nextAssignees = await api.removeAssignee(id, userId, 'assignee');
    if (loadGuard.isCurrent(ticket) && task.value?.id === id && Array.isArray(nextAssignees)) {
      task.value = { ...task.value, assignees: nextAssignees };
    }
  } catch (e) {
    toast.error((e as Error).message);
    return;
  }
  await reloadTask(id);
  emit('updated');
}

async function quickDue(offset: number) {
  const base = new Date();
  base.setDate(base.getDate() + offset);
  const pad = (n: number): string => String(n).padStart(2, '0');
  await patch({ dueAt: `${base.getFullYear()}-${pad(base.getMonth() + 1)}-${pad(base.getDate())}` });
}

/*
 * Права смотрящего на задачу — с сервера (жучок №228): наблюдатель и
 * посторонний только читают, снимать других — постановщик и администратор.
 */
const rights = computed(() => task.value?.rights ?? null);
const mayEdit = computed(() => rights.value?.edit !== false);
const mayChange = computed(() => rights.value?.changeStatus !== false);
const mayAddMembers = computed(() => rights.value?.addMembers !== false);
function mayRemoveMember(userId: number): boolean {
  if (rights.value?.removeOthers !== false) return true;
  return userId === currentUser.value?.id && rights.value?.comment !== false;
}

const beginTransition = useTaskTransition((id) => props.open && props.taskId === id && task.value?.id === id);
const blockerDialog = ref<InstanceType<typeof DevBlockedMoveDialog> | null>(null);
const returnReasonDialog = ref<InstanceType<typeof DevReturnReasonDialog> | null>(null);
const taskReturnBanner = computed<{ label: string; note: string | null } | null>(() => {
  const data = task.value?.data as Record<string, unknown> | undefined;
  const raw = typeof data?.lastReturnReason === 'string' ? data.lastReturnReason : '';
  if (!isTaskReturnReason(raw)) return null;
  const note = typeof data?.lastReturnNote === 'string' && data.lastReturnNote.trim()
    ? data.lastReturnNote.trim()
    : null;
  return { label: taskReturnReasonLabel(raw), note };
});
async function changeStatus(key: unknown) {
  if (typeof key !== 'string' || !task.value || key === task.value.statusKey) return;
  const id = task.value.id;
  const ticket = loadGuard.peek();
  let transition: ReturnType<typeof beginTransition>;
  let changed: unknown;
  try {
    // Задача с открытым блокером — тем же вопросом, что на доске «Разработки».
    if (isCompletingStatus(props.statuses.find((s) => s.key === key))
      && (!(await confirmBlockedClose(blockerDialog.value, id)) || task.value?.id !== id)) return;
    transition = beginTransition(id);
    changed = await withReturnReasonPrompt(
      (returnAnswer) => transition.run((closeChildren) =>
        api.setStatus(id, key, undefined, returnAnswer ? { closeChildren, ...returnAnswer } : { closeChildren })),
      () => returnReasonDialog.value?.ask() ?? Promise.resolve(null),
    );
    if (!changed) return;
  } catch (e) {
    toast.error((e as Error).message);
    return;
  }
  applyPatchedTask(id, changed, { statusKey: key }, ticket);
  await reloadTask(id);
  if (transition.current()) emit('updated');
}
async function toggleDone() {
  const target = isDone.value ? initialStatusKey.value : doneStatusKey.value;
  if (!target || !task.value) return;
  await changeStatus(target);
}
</script>

<template>
  <Sheet v-model:open="openProxy">
    <SheetContent v-if="task" side="right" class="w-full sm:max-w-md flex flex-col gap-0 p-0" :description="tr('Карточка задачи')">
      <SheetHeader class="border-b p-5">
        <SheetTitle class="sr-only">{{ tr('Задача #') }}{{ task.id }}</SheetTitle>
        <div class="mb-2 flex items-center justify-between gap-2 pr-7">
          <span class="text-xs font-medium tabular-nums text-muted-foreground">{{ tr('Задача #') }}{{ task.id }}</span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            class="h-7 gap-1.5 px-2 text-xs text-muted-foreground hover:text-foreground"
            @click="openFullCard"
          >
            <ExternalLink class="size-3.5" /> {{ tr('Открыть полную карточку') }} </Button>
        </div>
        <RecordPresence
          v-if="open && task.id === taskId && currentUser && currentUser.isStaff !== false"
          :key="task.id"
          :record-id="task.id"
          class="mb-3 pr-7"
        />
        <div class="flex items-start gap-3">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            class="mt-0.5 size-6 shrink-0 rounded-full border-2 p-0 [&_svg:not(.v5b-glass-icon)]:size-3"
            :class="isDone
              ? 'border-primary bg-primary enabled:aria-[pressed=true]:border-primary enabled:aria-[pressed=true]:bg-primary enabled:aria-[pressed=true]:text-primary-foreground enabled:aria-[pressed=true]:hover:bg-primary-hover'
              : 'border-muted-foreground/40 hover:border-primary hover:bg-transparent'"
            :disabled="!mayChange"
            :aria-pressed="isDone"
            :aria-label="isDone ? tr('Вернуть в работу') : tr('Выполнить')"
            :title="mayChange ? undefined : (rights?.readOnlyReason ?? undefined)"
            @click="toggleDone"
          >
            <Check class="size-3" :class="isDone ? 'text-primary-foreground' : 'text-transparent'" />
          </Button>
          <textarea
            v-if="narrowScreen" v-model="titleDraft" :readonly="rights?.edit === false"
            :aria-label="tr('Название задачи')" :placeholder="tr('Название задачи')"
            class="field-sizing-content max-h-24 min-w-0 flex-1 resize-none rounded-md bg-transparent text-base font-semibold focus-visible:focus-ring"
            :class="isDone ? 'text-muted-foreground line-through' : ''" rows="2"
            @blur="saveTitle" @keydown.enter.prevent="($event.target as HTMLTextAreaElement).blur()"
          />
          <Input
            v-else
            v-model="titleDraft"
            class="border-0 px-0 text-base font-semibold shadow-none focus-visible:ring-0"
            :class="isDone ? 'text-muted-foreground line-through' : ''"
            :readonly="rights?.edit === false"
            :placeholder="tr('Название задачи')"
            @blur="saveTitle"
            @keyup.enter="($event.target as HTMLInputElement).blur()"
          />
        </div>
      </SheetHeader>

      <div class="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-5 max-md:[&>div]:flex-col max-md:[&>div]:items-stretch max-md:[&>div]:gap-1.5">
        <!-- статус -->
        <div
          v-if="taskReturnBanner"
          data-test="return-reason-banner"
          role="status"
          class="rounded-lg border border-status-warning-border bg-status-warning-bg px-3 py-2 text-xs text-status-warning-fg"
        >
          <span class="font-medium">{{ tr('Возврат с проверки:') }} {{ taskReturnBanner.label }}</span>
          <span v-if="taskReturnBanner.note"> — {{ taskReturnBanner.note }}</span>
        </div>
        <div class="flex items-center gap-3">
          <span class="w-24 shrink-0 text-xs font-medium text-muted-foreground">{{ tr('Статус') }}</span>
          <Select :model-value="task.statusKey ?? undefined" :disabled="!mayChange" @update:model-value="changeStatus">
            <SelectTrigger class="h-8"><SelectValue /></SelectTrigger>
            <SelectContent>
              <!-- Архивные статусы не предлагаем, текущий остаётся (жучок №116, п. 4). -->
              <SelectItem v-for="s in pickableStatuses(statuses, task.statusKey)" :key="s.key" :value="s.key">{{ s.name }}</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <!-- срок -->
        <div class="flex items-center gap-3">
          <span class="flex w-24 shrink-0 items-center gap-1.5 text-xs font-medium text-muted-foreground"><CalendarDays class="size-3.5" /> {{ tr('Срок') }}</span>
          <div class="flex flex-wrap items-center gap-1.5">
            <input
              type="date"
              class="h-8 rounded-md border border-input bg-transparent px-2 text-sm shadow-sm focus:outline-none focus:ring-2 focus:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
              :value="toDateInput(task.dueAt)"
              :disabled="rights?.edit === false"
              :title="rights?.edit === false ? (rights?.readOnlyReason ?? undefined) : undefined"
              @change="onDueChange"
              @blur="onDueBlur"
            />
            <Button variant="ghost" size="sm" class="h-7 px-2 text-xs" :disabled="rights?.edit === false" @click="quickDue(0)">{{ tr('Сегодня') }}</Button>
            <Button variant="ghost" size="sm" class="h-7 px-2 text-xs" :disabled="rights?.edit === false" @click="quickDue(1)">{{ tr('Завтра') }}</Button>
            <Button
              v-if="!isDone"
              variant="ghost"
              size="sm"
              class="h-7 shrink-0 gap-1 whitespace-nowrap px-2 text-xs"
              :class="someday ? 'bg-primary/10 text-primary hover:bg-primary/15' : 'text-muted-foreground'"
              :disabled="rights?.edit === false"
              :aria-pressed="someday"
              @click="toggleSomeday"
            ><Clock class="size-3 shrink-0" /> {{ tr('Когда-нибудь') }}</Button>
            <!-- Снять срок можно только у задач «Разработки»: в остальных
                 разделах срок обязателен, и сервер такую правку отклоняет. -->
            <Button
              v-if="task.dueAt && isDev"
              variant="ghost" size="sm" class="h-7 px-2 text-xs text-muted-foreground"
              :disabled="rights?.edit === false"
              @click="setDueFromInput('')"
            >{{ tr('Убрать') }}</Button>
          </div>
        </div>

        <!-- приоритет -->
        <div class="flex items-center gap-3">
          <span class="flex w-24 shrink-0 items-center gap-1.5 text-xs font-medium text-muted-foreground"><Flag class="size-3.5" /> {{ tr('Приоритет') }}</span>
          <div class="flex flex-wrap gap-1.5">
            <Button
              v-for="p in PRIORITIES" :key="p.level"
              type="button"
              variant="ghost"
              size="xs"
              class="h-auto rounded-md px-2.5 py-1 text-xs ring-1"
              :class="prio === p.level
                ? [p.ring, p.level === 1 ? 'hover:bg-status-danger-bg active:bg-status-danger-bg' : p.level === 2 ? 'hover:bg-status-warning-bg active:bg-status-warning-bg' : 'hover:bg-surface-hover active:bg-surface-hover']
                : 'ring-border text-muted-foreground hover:bg-surface-hover'"
              :disabled="rights?.edit === false"
              @click="setPriority(p.level)"
            >{{ tr(p.label) }}</Button>
          </div>
        </div>

        <!-- теги -->
        <div class="flex items-start gap-3">
          <span class="flex w-24 shrink-0 items-center gap-1.5 pt-1.5 text-xs font-medium text-muted-foreground"><TagIcon class="size-3.5" /> {{ tr('Теги') }}</span>
          <div class="flex flex-1 flex-wrap items-center gap-1.5">
            <span
              v-for="t in tags" :key="t"
              class="inline-flex items-center gap-0.5 rounded-full pl-2.5 pr-0.5 text-xs font-medium"
              :class="tagColor(t)"
            >
              <span>#{{ t }}</span>
              <Button
                v-if="mayEdit"
                type="button"
                variant="ghost"
                size="icon-xs"
                class="size-6 rounded-full opacity-70 hover:bg-foreground/10 hover:opacity-100 [&_svg:not(.v5b-glass-icon)]:size-3"
                :aria-label="tr('Убрать тег {v0}', { v0: t })"
                @click="removeTag(t)"
              ><X class="size-3" /></Button>
            </span>
            <Input
              v-model="newTag"
              class="h-7 w-28 text-xs"
              :placeholder="tr('+ тег')"
              :disabled="rights?.edit === false || tagSaving"
              @keyup.enter="addTag"
            />
          </div>
        </div>

        <!-- исполнители: назначаются прямо в панели -->
        <div class="flex items-start gap-3">
          <span class="w-24 shrink-0 pt-1 text-xs font-medium text-muted-foreground">{{ tr('Исполнители') }}</span>
          <div class="flex flex-1 flex-wrap items-center gap-1.5">
            <span
              v-for="a in taskAssignees" :key="a.id"
              class="inline-flex items-center gap-0.5 rounded-full bg-muted pl-2.5 pr-0.5 text-xs"
            >
              <span>{{ a.name }}</span>
              <Button
                v-if="mayRemoveMember(a.id)"
                type="button"
                variant="ghost"
                size="icon-xs"
                class="size-6 rounded-full opacity-70 hover:bg-foreground/10 hover:opacity-100 [&_svg:not(.v5b-glass-icon)]:size-3"
                :title="tr('Снять с задачи')"
                :aria-label="tr('Снять {v0} с задачи', { v0: a.name })"
                @click="removeAssignee(a.id)"
              >
                <X class="size-3" />
              </Button>
            </span>
            <span v-if="!taskAssignees.length" class="text-xs text-muted-foreground">{{ tr('не назначены') }}</span>
            <!-- Поиск по имени и сотрудники выше агентов — как в полной
                 карточке (жучок №181): в прежнем списке без поиска нужного
                 сотрудника искали прокруткой под ИИ-агентами. -->
            <PersonPickMenu v-if="mayAddMembers" :people="staff" :exclude="taskAssignees.map((a) => a.id)" :title="tr('Добавить исполнителя')" @pick="addAssignee">
              <Button
                type="button"
                variant="outline"
                size="xs"
                class="h-auto min-h-6 rounded-full border-dashed px-2.5 py-0 text-xs font-normal text-muted-foreground hover:text-foreground"
              >{{ tr('+ исполнитель') }}</Button>
            </PersonPickMenu>
          </div>
        </div>

        <Separator />

        <!-- лента -->
        <div>
          <h4 class="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{{ tr('Лента') }}</h4>
          <div class="flex flex-col gap-3">
            <div v-for="a in feed" :key="a.id" class="text-sm">
              <span class="text-muted-foreground">{{ feedLine(a) || tr('Без текста') }}</span>
              <span class="ml-2 text-xs text-muted-foreground/70">{{ new Date(a.createdAt).toLocaleString(intlLocale()) }}</span>
            </div>
            <div v-if="!feed.length" class="text-sm text-muted-foreground">{{ tr('Пока пусто') }}</div>
          </div>
        </div>
      </div>
    </SheetContent>
    <!-- Карточки ещё (или уже) нет: панель не пустая, а говорит, что происходит. -->
    <SheetContent v-else-if="open" side="right" class="w-full sm:max-w-md p-5" :description="tr('Карточка задачи')">
      <SheetHeader class="sr-only"><SheetTitle>{{ tr('Задача') }}</SheetTitle></SheetHeader>
      <div v-if="loadError" class="flex flex-col items-start gap-2 text-sm">
        <p class="text-destructive">{{ loadError }}</p>
        <Button variant="outline" size="sm" @click="retryLoad">{{ tr('Повторить') }}</Button>
      </div>
      <div v-else class="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 class="size-4 animate-spin" /> {{ tr('Открываем…') }} </div>
    </SheetContent>
    <DevBlockedMoveDialog ref="blockerDialog" />
    <DevReturnReasonDialog ref="returnReasonDialog" />
  </Sheet>
</template>
