<script setup lang="ts">
import { confirmAction } from '@/lib/action-help';
import { openPromptDialog } from '@/lib/confirm-dialog';
import { toast } from '@/components/ui/sonner';
import { computed, reactive, ref, watch } from 'vue';
import { req } from '../http';
import type { ObjectTypeTransition, ObjectTypeTransitionsResponse } from '../api';
import { solidBadgeColors } from '../records/status-contrast';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Table, TableBody, TableCell, TableEmpty, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ArrowRight, Plus, Pencil, Trash2 } from '@/components/icons';
import { t } from '@/i18n';

// --- props ---
const props = defineProps<{ objectTypeKey: string }>();

// --- типы ответов API (read-эндпоинты уже существуют) ---
interface StatusRow {
  id: number;
  key: string;
  name: string;
  color: string;
  active: boolean;
  is_initial: boolean;
  position: number;
  time_limit_minutes: number | null;
  wip_limit: number | null;
  /** Исход воронки: по нему считаются конверсия и «выиграно/проиграно». */
  outcome: 'won' | 'lost' | null;
  /** Архивный: записи его сохраняют, для выбора не предлагается (жучок №116). */
  archived?: boolean;
}
interface ObjectTypeDetail {
  id: number;
  key: string;
  name: string;
  base: string;
  status_set_id: number | null;
  fields: unknown[];
  statuses: StatusRow[];
}

// --- состояние ---
const meta = ref<ObjectTypeDetail | null>(null);
const transitions = ref<ObjectTypeTransition[]>([]);
const transitionsError = ref('');
const loading = ref(false);
const error = ref('');
const busyStatusId = ref<number | null>(null);

const OUTCOME_NONE = '__none__';
const ANY_FROM_STATUS = '__any__';
const ROLE_LABELS: Record<string, string> = {
  owner: t('Владелец'),
  admin: t('Администратор'),
  member: t('Сотрудник'),
};

function message(e: unknown): string {
  return e instanceof Error ? e.message : t('Непредвиденная ошибка');
}

async function loadTransitions(): Promise<void> {
  transitionsError.value = '';
  try {
    const key = encodeURIComponent(props.objectTypeKey);
    const nextTransitions = await req<ObjectTypeTransitionsResponse>(`/api/object-types/${key}/transitions`);
    transitions.value = Array.isArray(nextTransitions?.transitions) ? nextTransitions.transitions : [];
  } catch (e) {
    transitions.value = [];
    transitionsError.value = message(e);
  }
}

async function load(): Promise<void> {
  loading.value = true;
  error.value = '';
  transitionsError.value = '';
  try {
    const key = encodeURIComponent(props.objectTypeKey);
    const [metaRes, transitionsRes] = await Promise.allSettled([
      req<ObjectTypeDetail>(`/api/object-types/${key}`),
      req<ObjectTypeTransitionsResponse>(`/api/object-types/${key}/transitions`),
    ]);
    if (metaRes.status === 'rejected') {
      error.value = message(metaRes.reason);
      return;
    }
    meta.value = metaRes.value;
    if (transitionsRes.status === 'rejected') {
      transitions.value = [];
      transitionsError.value = message(transitionsRes.reason);
    } else {
      transitions.value = Array.isArray(transitionsRes.value?.transitions) ? transitionsRes.value.transitions : [];
    }
  } finally {
    loading.value = false;
  }
}
watch(() => props.objectTypeKey, load, { immediate: true });

const statuses = computed<StatusRow[]>(() => meta.value?.statuses ?? []);
const statusByKey = computed(() => new Map(statuses.value.map((s) => [s.key, s])));
const hasStatusSet = computed(() => meta.value?.status_set_id != null);

// --- slug из названия ---
const TRANSLIT: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i',
  й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't',
  у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '',
  э: 'e', ю: 'yu', я: 'ya'
};
function slugify(input: string): string {
  return input
    .toLowerCase()
    .split('')
    .map((ch) => TRANSLIT[ch] ?? ch)
    .join('')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
}

const DEFAULT_COLOR = '#005fa3';

// --- модалка создания ---
interface StatusForm {
  name: string;
  key: string;
  keyTouched: boolean;
  color: string;
  active: boolean;
}
function emptyForm(): StatusForm {
  return { name: '', key: '', keyTouched: false, color: DEFAULT_COLOR, active: true };
}
const showCreate = ref(false);
const form = reactive<StatusForm>(emptyForm());
const saving = ref(false);

function openCreate(): void {
  Object.assign(form, emptyForm());
  showCreate.value = true;
}
function closeCreate(): void {
  showCreate.value = false;
}

watch(
  () => form.name,
  (name) => {
    if (!form.keyTouched) form.key = slugify(name);
  }
);

const canSave = computed(() => form.name.trim().length > 0 && form.key.trim().length > 0);

async function submitCreate(): Promise<void> {
  if (!canSave.value || saving.value) return;
  saving.value = true;
  try {
    await req<StatusRow>(`/api/object-types/${encodeURIComponent(props.objectTypeKey)}/statuses`, {
      method: 'POST',
      body: JSON.stringify({
        key: form.key.trim(),
        name: form.name.trim(),
        color: form.color,
        active: form.active
      })
    });
    closeCreate();
    await load();
  } catch (e) {
    toast.error(message(e));
  } finally {
    saving.value = false;
  }
}

// --- инлайн-правка (PATCH) ---
async function patchStatus(
  s: StatusRow,
  body: Partial<Pick<StatusRow, 'name' | 'color' | 'active' | 'time_limit_minutes' | 'wip_limit' | 'outcome' | 'archived'>>,
  successMessage?: string,
): Promise<void> {
  busyStatusId.value = s.id;
  try {
    await req<StatusRow>(`/api/statuses/${s.id}`, {
      method: 'PATCH',
      body: JSON.stringify(body)
    });
    await load();
    if (successMessage) toast.success(successMessage);
  } catch (e) {
    toast.error(message(e));
  } finally {
    busyStatusId.value = null;
  }
}
async function renameStatus(s: StatusRow): Promise<void> {
  const next = await openPromptDialog({
    title: t('Переименовать статус'),
    message: t('Введите новое название статуса:'),
    defaultValue: s.name,
    required: true,
    confirmLabel: t('Сохранить'),
  });
  if (next == null) return;
  const name = next.trim();
  if (!name || name === s.name) return;
  void patchStatus(s, { name });
}
function changeColor(s: StatusRow, color: string): void {
  if (color && color !== s.color) void patchStatus(s, { color });
}
async function toggleActive(s: StatusRow): Promise<void> {
  if (busyStatusId.value === s.id) return;
  const nextActive = !s.active;
  const ok = await confirmAction(
    nextActive ? t('Сделать статус «{v0}» активным?', { v0: s.name }) : t('Сделать статус «{v0}» неактивным?', { v0: s.name }),
    {
      effect: nextActive
        ? t('Статус снова станет рабочим (активным) в списках, фильтрах и отчётах.')
        : t('Статус станет завершающим (неактивным) — записи в нём перестанут считаться открытыми.'),
      scope: t('Все записи этого типа объекта в выбранном статусе.'),
      undo: t('Повторно нажмите на состояние статуса, чтобы вернуть прежний режим.'),
    },
    { confirmLabel: nextActive ? t('Сделать активным') : t('Сделать неактивным') },
  );
  if (!ok) return;
  await patchStatus(
    s,
    { active: nextActive },
    nextActive ? t('Статус «{v0}» снова активен', { v0: s.name }) : t('Статус «{v0}» переведён в неактивные', { v0: s.name }),
  );
}
/*
 * Архивный статус: у записей остаётся, а в карточке, быстрой карточке и
 * массовой смене не предлагается; фильтр и канбан показывают его, только пока
 * он есть у записей. Так убраны статусы-процессы Planfix («Устаревший процесс»,
 * «Актуальная статья») из выбора у задач (жучок №116, п. 4).
 */
async function toggleArchived(s: StatusRow): Promise<void> {
  if (busyStatusId.value === s.id) return;
  const nextArchived = !s.archived;
  const ok = await confirmAction(
    nextArchived ? t('Перенести статус «{v0}» в архив?', { v0: s.name }) : t('Вернуть статус «{v0}» из архива?', { v0: s.name }),
    {
      effect: nextArchived
        ? t('Статус перестанет предлагаться для выбора в карточках и массовых операциях.')
        : t('Статус снова появится в списке выбора в карточках и массовых операциях.'),
      scope: t('Существующие записи в этом статусе сохранят его без изменений.'),
      undo: t('Нажмите на метку архива повторно, чтобы переключить обратно.'),
    },
    { confirmLabel: nextArchived ? t('В архив') : t('Вернуть в выбор') },
  );
  if (!ok) return;
  await patchStatus(
    s,
    { archived: nextArchived },
    nextArchived ? t('Статус «{v0}» перенесён в архив', { v0: s.name }) : t('Статус «{v0}» возвращён в выбор', { v0: s.name }),
  );
}
// SLA-лимит пребывания в статусе (мин). Пусто/0 → снять контроль (null).
function setLimit(s: StatusRow, raw: string): void {
  const n = Number(raw);
  const next = raw.trim() === '' || !Number.isFinite(n) || n < 1 ? null : Math.trunc(n);
  if (next === s.time_limit_minutes) return;
  void patchStatus(s, { time_limit_minutes: next });
}
// WIP-лимит колонки Kanban (макс. записей в статусе). Пусто/0 → без лимита (null).
function setWip(s: StatusRow, raw: string): void {
  const n = Number(raw);
  const next = raw.trim() === '' || !Number.isFinite(n) || n < 1 ? null : Math.trunc(n);
  if (next === s.wip_limit) return;
  void patchStatus(s, { wip_limit: next });
}

/**
 * Пометка исхода воронки. Без неё конверсия и топ ответственных считаются по
 * старым ключам won/lost — а конструктор генерит ключ транслитерацией названия,
 * так что у своей воронки таких ключей просто нет.
 */
function setOutcome(s: StatusRow, raw: unknown): void {
  const str = typeof raw === 'string' ? raw : '';
  const next = str === 'won' || str === 'lost' ? str : null;
  if (next === (s.outcome ?? null)) return;
  void patchStatus(s, { outcome: next });
}

// --- удаление (DELETE) ---
async function removeStatus(s: StatusRow): Promise<void> {
  if (!(await confirmAction(t('Удалить статус «{v0}»?', { v0: s.name }), {'effect': t('Статус будет удалён из набора.'), 'scope': t('Выбранный статус; проверьте переходы и записи, которые его используют.'), 'undo': t('Сохраните настройки заранее; автоматической отмены нет.')}))) return;
  try {
    await req<unknown>(`/api/statuses/${s.id}`, { method: 'DELETE' });
    await load();
  } catch (e) {
    toast.error(message(e));
  }
}

// --- переходы статусов (граф процесса, #244) ---
const newTransitionFrom = ref<string>(ANY_FROM_STATUS);
const newTransitionTo = ref<string>('');
const newTransitionRequireComment = ref(false);
const addingTransition = ref(false);
const updatingTransitionId = ref<number | null>(null);

watch(() => props.objectTypeKey, () => {
  newTransitionFrom.value = ANY_FROM_STATUS;
  newTransitionTo.value = '';
  newTransitionRequireComment.value = false;
});

const canAddTransition = computed(() => {
  if (!hasStatusSet.value || !newTransitionTo.value || addingTransition.value) return false;
  if (newTransitionFrom.value !== ANY_FROM_STATUS && newTransitionFrom.value === newTransitionTo.value) return false;
  return true;
});

function statusLabel(key: string | null): string {
  if (!key) return t('Любой статус');
  return statusByKey.value.get(key)?.name ?? key;
}

function rolesLabel(roles: string[] | null): string {
  if (!roles || roles.length === 0) return t('Все роли');
  return roles.map((r) => ROLE_LABELS[r] ?? r).join(', ');
}

async function addTransition(): Promise<void> {
  if (!canAddTransition.value) return;
  addingTransition.value = true;
  try {
    const res = await req<{ id: number; created?: boolean; updated?: boolean }>(
      `/api/object-types/${encodeURIComponent(props.objectTypeKey)}/transitions`,
      {
        method: 'POST',
        body: JSON.stringify({
          fromKey: newTransitionFrom.value === ANY_FROM_STATUS ? null : newTransitionFrom.value,
          toKey: newTransitionTo.value,
          requireComment: newTransitionRequireComment.value,
        }),
      },
    );
    newTransitionRequireComment.value = false;
    toast.success(res?.updated ? t('Переход обновлён') : t('Переход добавлен'));
    await load();
  } catch (e) {
    toast.error(message(e));
  } finally {
    addingTransition.value = false;
  }
}

async function toggleTransitionComment(tr: ObjectTypeTransition, checked: boolean | 'indeterminate'): Promise<void> {
  const next = checked === true;
  if (next === tr.requireComment || updatingTransitionId.value === tr.id) return;
  updatingTransitionId.value = tr.id;
  try {
    await req<{ ok: true }>(`/api/transitions/${tr.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ requireComment: next }),
    });
    transitions.value = transitions.value.map((item) =>
      item.id === tr.id ? { ...item, requireComment: next } : item,
    );
  } catch (e) {
    toast.error(message(e));
  } finally {
    updatingTransitionId.value = null;
  }
}

async function removeTransition(tr: ObjectTypeTransition): Promise<void> {
  const fromName = statusLabel(tr.fromStatusKey);
  const toName = statusLabel(tr.toStatusKey);
  if (!(await confirmAction(t('Удалить переход «{v0} → {v1}»?', { v0: fromName, v1: toName }), {
    effect: t('Переход будет удалён из графа процесса.'),
    scope: t('Если в графе не останется ни одного перехода, снова станут доступны любые переходы.'),
    undo: t('Переход можно добавить заново в любой момент.'),
  }))) return;
  try {
    await req<{ ok: true }>(`/api/transitions/${tr.id}`, { method: 'DELETE' });
    toast.success(t('Переход удалён'));
    await load();
  } catch (e) {
    toast.error(message(e));
  }
}
</script>

<template>
  <div class="mb-4 flex items-center gap-3">
    <h3 class="text-lg font-semibold text-foreground">{{ t('Статусы') }}</h3>
    <Badge variant="secondary">{{ statuses.length }}</Badge>
    <div class="flex-1"></div>
    <Button type="button" variant="default" size="sm" :disabled="!hasStatusSet" @click="openCreate"><Plus class="size-4" /> {{ t('Статус') }}</Button>
  </div>

  <Banner v-if="error" tone="danger">
    {{ error }}
  </Banner>
  <div
    v-else-if="!hasStatusSet && !loading"
    class="rounded-card border bg-card p-10 text-center text-sm text-muted-foreground shadow-card"
  > {{ t('У этого типа нет набора статусов') }} </div>
  <div v-else class="rounded-card border bg-card shadow-card">
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead class="w-12"></TableHead>
          <TableHead>{{ t('Название') }}</TableHead>
          <TableHead>{{ t('Ключ') }}</TableHead>
          <TableHead class="w-36">{{ t('Состояние') }}</TableHead>
          <TableHead class="w-40">{{ t('Исход воронки') }}</TableHead>
          <TableHead class="w-28">{{ t('SLA (мин)') }}</TableHead>
          <TableHead class="w-28">WIP</TableHead>
          <TableHead class="w-28 text-right"></TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <TableRow v-for="s in statuses" :key="s.id">
          <TableCell>
            <input
              type="color"
              :aria-label="t('Цвет статуса {v0}', { v0: s.name })"
              class="h-6 w-8 cursor-pointer rounded border border-border p-0"
              :value="s.color"
              @change="changeColor(s, ($event.target as HTMLInputElement).value)"
            />
          </TableCell>
          <TableCell>
            <span
              class="inline-block rounded-full px-2.5 py-0.5 text-xs font-medium"
              :style="solidBadgeColors(s.color)"
            >{{ s.name }}</span>
            <span v-if="s.is_initial" class="ml-2 text-xs text-muted-foreground">{{ t('начальный') }}</span>
          </TableCell>
          <TableCell>
            <code class="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground">{{ s.key }}</code>
          </TableCell>
          <TableCell>
            <div class="flex flex-col items-start gap-0.5">
              <Button
                type="button"
                variant="ghost"
                size="xs"
                class="-ml-2 h-7 gap-1.5 px-2 text-sm font-normal"
                :disabled="busyStatusId === s.id"
                :aria-busy="busyStatusId === s.id || undefined"
                @click="toggleActive(s)"
              >
                <span
                  class="inline-block size-2 rounded-full"
                  :class="s.active ? 'bg-primary' : 'bg-muted-foreground/40'"
                ></span>
                <span :class="s.active ? 'text-foreground' : 'text-muted-foreground'">
                  {{ s.active ? t('Активный') : t('Неактивный') }}
                </span>
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                class="-ml-2 h-6 px-2 text-xs font-normal"
                :class="s.archived ? 'text-status-warning-fg hover:text-status-warning-fg' : 'text-muted-foreground hover:text-foreground'"
                :disabled="busyStatusId === s.id"
                :aria-busy="busyStatusId === s.id || undefined"
                :title="s.archived
                  ? t('Архивный: у записей остаётся, но для выбора не предлагается. Нажмите, чтобы вернуть в выбор.')
                  : t('Нажмите, чтобы убрать статус из выбора: у записей он останется, фильтр покажет его, пока он у кого-то есть.')"
                @click="toggleArchived(s)"
              >{{ s.archived ? t('в архиве') : t('в выборе') }}</Button>
            </div>
          </TableCell>
          <TableCell>
            <Select
              :model-value="s.outcome ?? OUTCOME_NONE"
              @update:model-value="setOutcome(s, $event)"
            >
              <SelectTrigger
                class="h-8 w-36 text-sm"
                :aria-label="t('Исход воронки для статуса {v0}', { v0: s.name })"
                :title="t('По этой пометке считаются конверсия, «выиграно/проиграно» и топ ответственных.')"
              >
                <SelectValue placeholder="—" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem :value="OUTCOME_NONE">—</SelectItem>
                <SelectItem value="won">{{ t('Успех') }}</SelectItem>
                <SelectItem value="lost">{{ t('Проигрыш') }}</SelectItem>
              </SelectContent>
            </Select>
          </TableCell>
          <TableCell>
            <Input
              type="number"
              min="1"
              step="1"
              placeholder="—"
              class="h-8 w-20 px-2 tabular-nums"
              :model-value="s.time_limit_minutes ?? ''"
              :aria-label="t('SLA-лимит (мин) для статуса {v0}', { v0: s.name })"
              :title="t('Лимит пребывания в статусе (мин). Пусто — без контроля.')"
              @change="setLimit(s, ($event.target as HTMLInputElement).value)"
            />
          </TableCell>
          <TableCell>
            <Input
              type="number"
              min="1"
              step="1"
              placeholder="—"
              class="h-8 w-20 px-2 tabular-nums"
              :model-value="s.wip_limit ?? ''"
              :aria-label="t('WIP-лимит для статуса {v0}', { v0: s.name })"
              :title="t('WIP-лимит колонки Kanban (макс. записей в статусе). Пусто — без лимита.')"
              @change="setWip(s, ($event.target as HTMLInputElement).value)"
            />
          </TableCell>
          <TableCell class="text-right whitespace-nowrap">
            <ButtonGroup :attached="false" class="gap-0.5" :aria-label="t('Действия со статусом {v0}', { v0: s.name })">
              <Button type="button" variant="ghost" size="icon-sm" :aria-label="t('Изменить')" @click="renameStatus(s)">
                <Pencil class="size-4" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                class="text-destructive hover:bg-[var(--v5b-destructive-soft-bg)] hover:text-[var(--v5b-destructive-soft-fg)]"
                :aria-label="t('Удалить')"
                @click="removeStatus(s)"
              >
                <Trash2 class="size-4" />
              </Button>
            </ButtonGroup>
          </TableCell>
        </TableRow>
        <TableEmpty v-if="!statuses.length && !loading" :colspan="8">{{ t('Статусов пока нет') }}</TableEmpty>
      </TableBody>
    </Table>
  </div>

  <!-- Переходы статусов (граф процесса, #244) -->
  <section
    v-if="hasStatusSet"
    data-test="status-transitions-section"
    class="mt-6 flex flex-col gap-3"
  >
    <div class="flex flex-wrap items-center gap-2">
      <h4 class="text-base font-semibold text-foreground">{{ t('Переходы статусов') }}</h4>
      <Badge v-if="!transitionsError" variant="secondary" data-test="transitions-count">{{ transitions.length }}</Badge>
      <p v-if="!transitionsError" class="w-full text-xs text-muted-foreground sm:w-auto sm:ml-2">
        {{ transitions.length
          ? t('Разрешены только указанные переходы; остальные блокируются сервером, карточкой и доской.')
          : t('Граф не задан — разрешены любые переходы между статусами.') }}
      </p>
    </div>

    <Banner
      v-if="transitionsError"
      tone="danger"
      :title="t('Не удалось загрузить переходы статусов')"
      data-test="transitions-error"
    >
      {{ transitionsError }}
      <template #actions>
        <Button type="button" variant="outline" size="xs" @click="loadTransitions">{{ t('Повторить') }}</Button>
      </template>
    </Banner>

    <template v-else>
    <div class="flex flex-wrap items-end gap-2.5 rounded-card border border-border bg-card p-3 shadow-card">
      <div class="flex min-w-[170px] flex-1 flex-col gap-1">
        <Label class="text-xs text-muted-foreground">{{ t('Из статуса') }}</Label>
        <Select v-model="newTransitionFrom">
          <SelectTrigger class="h-9" :aria-label="t('Исходный статус перехода')" data-test="transition-from-select">
            <SelectValue :placeholder="t('Выберите исходный статус')" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem :value="ANY_FROM_STATUS">{{ t('Из любого статуса') }}</SelectItem>
            <SelectItem v-for="s in statuses" :key="s.key" :value="s.key">{{ s.name }}</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <ArrowRight class="mb-2.5 hidden size-4 shrink-0 text-muted-foreground sm:block" aria-hidden="true" />

      <div class="flex min-w-[170px] flex-1 flex-col gap-1">
        <Label class="text-xs text-muted-foreground">{{ t('В статус') }}</Label>
        <Select v-model="newTransitionTo">
          <SelectTrigger class="h-9" :aria-label="t('Целевой статус перехода')" data-test="transition-to-select">
            <SelectValue :placeholder="t('Выберите целевой статус')" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem v-for="s in statuses" :key="s.key" :value="s.key">{{ s.name }}</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <label class="mb-1.5 flex min-h-8 cursor-pointer items-center gap-1.5 px-1 text-xs text-foreground">
        <Checkbox
          :model-value="newTransitionRequireComment"
          :aria-label="t('Требуется комментарий для нового перехода')"
          data-test="transition-new-comment"
          @update:model-value="newTransitionRequireComment = $event === true"
        />
        <span>{{ t('Требуется комментарий') }}</span>
      </label>

      <Button
        type="button"
        variant="default"
        size="sm"
        class="h-9 shrink-0"
        data-test="transition-add-btn"
        :disabled="!canAddTransition"
        @click="addTransition"
      >
        <Plus class="size-4" /> {{ addingTransition ? t('Добавление…') : t('Добавить переход') }}
      </Button>
    </div>

    <div class="rounded-card border border-border bg-card shadow-card">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{{ t('Из статуса') }}</TableHead>
            <TableHead class="w-8"></TableHead>
            <TableHead>{{ t('В статус') }}</TableHead>
            <TableHead class="w-44">{{ t('Комментарий') }}</TableHead>
            <TableHead class="w-40">{{ t('Роли') }}</TableHead>
            <TableHead class="w-16 text-right"></TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow v-for="tr in transitions" :key="tr.id" :data-transition-id="tr.id">
            <TableCell>
              <span
                v-if="tr.fromStatusKey"
                class="inline-block rounded-full px-2.5 py-0.5 text-xs font-medium"
                :style="solidBadgeColors(statusByKey.get(tr.fromStatusKey)?.color)"
              >{{ statusLabel(tr.fromStatusKey) }}</span>
              <Badge v-else variant="outline" class="font-normal text-muted-foreground">{{ t('Любой статус') }}</Badge>
            </TableCell>
            <TableCell class="text-center">
              <ArrowRight class="inline-block size-3.5 text-muted-foreground" aria-hidden="true" />
            </TableCell>
            <TableCell>
              <span
                class="inline-block rounded-full px-2.5 py-0.5 text-xs font-medium"
                :style="solidBadgeColors(statusByKey.get(tr.toStatusKey)?.color)"
              >{{ statusLabel(tr.toStatusKey) }}</span>
            </TableCell>
            <TableCell>
              <label class="inline-flex min-h-7 cursor-pointer items-center gap-1.5 text-xs text-foreground">
                <Checkbox
                  :model-value="tr.requireComment"
                  :disabled="updatingTransitionId === tr.id"
                  :aria-label="t('Требуется комментарий для перехода {v0} → {v1}', { v0: statusLabel(tr.fromStatusKey), v1: statusLabel(tr.toStatusKey) })"
                  :data-test="`transition-comment-${tr.id}`"
                  @update:model-value="toggleTransitionComment(tr, $event)"
                />
                <span :class="tr.requireComment ? 'text-foreground' : 'text-muted-foreground'">
                  {{ tr.requireComment ? t('Обязателен') : t('Необязателен') }}
                </span>
              </label>
            </TableCell>
            <TableCell>
              <span class="text-xs text-muted-foreground">{{ rolesLabel(tr.allowedRoles) }}</span>
            </TableCell>
            <TableCell class="text-right">
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                class="text-destructive hover:bg-[var(--v5b-destructive-soft-bg)] hover:text-[var(--v5b-destructive-soft-fg)]"
                :aria-label="t('Удалить переход {v0} → {v1}', { v0: statusLabel(tr.fromStatusKey), v1: statusLabel(tr.toStatusKey) })"
                :data-test="`transition-delete-${tr.id}`"
                @click="removeTransition(tr)"
              >
                <Trash2 class="size-4" />
              </Button>
            </TableCell>
          </TableRow>
          <TableEmpty v-if="!transitions.length && !loading" :colspan="6"> {{ t('Переходы не ограничены — добавьте первый переход, чтобы включить правила процесса') }} </TableEmpty>
        </TableBody>
      </Table>
    </div>
    </template>
  </section>

  <!-- модалка создания статуса -->
  <Dialog v-model:open="showCreate">
    <DialogContent>
      <DialogHeader><DialogTitle>{{ t('Новый статус') }}</DialogTitle></DialogHeader>
      <div class="flex flex-col gap-3">
        <div class="flex flex-col gap-1.5">
          <Label>{{ t('Название') }}</Label>
          <Input v-model="form.name" :placeholder="t('Например, В работе')" />
        </div>

        <div class="flex flex-col gap-1.5">
          <Label>{{ t('Ключ') }}</Label>
          <Input v-model="form.key" placeholder="auto" @input="form.keyTouched = true" />
        </div>

        <div class="flex flex-col gap-1.5">
          <Label>{{ t('Цвет') }}</Label>
          <input type="color" class="h-9 w-16 cursor-pointer rounded border border-border p-0" v-model="form.color" />
        </div>

        <label class="flex min-h-8 cursor-pointer items-center gap-2 text-sm">
          <Checkbox
            :model-value="form.active"
            :aria-label="t('Активный статус')"
            @update:model-value="form.active = $event === true"
          />
          <span class="text-foreground">{{ t('Активный') }}</span>
        </label>
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" size="default" @click="closeCreate">{{ t('Отмена') }}</Button>
        <Button type="button" variant="default" size="default" :disabled="!canSave || saving" @click="submitCreate">
          {{ saving ? t('Сохранение…') : t('Сохранить') }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
