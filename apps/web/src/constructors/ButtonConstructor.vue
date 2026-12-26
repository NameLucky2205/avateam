<script setup lang="ts">
import { confirmAction } from '@/lib/action-help';
import { toast } from '@/components/ui/sonner';
import { computed, reactive, ref, watch } from 'vue';
import { req } from '../http';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableEmpty, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Plus, Pencil, Trash2 } from '@/components/icons';
import { t } from '@/i18n';

// --- props ---
const props = defineProps<{ objectTypeKey: string }>();

// --- типы ответов API ---
// read-эндпоинты типа объекта и сценариев уже существуют;
// эндпоинты кнопок реализуются ровно под эти формы.
interface StatusRow {
  key: string;
  name: string;
  color: string;
  active: boolean;
}
interface ObjectTypeDetail {
  key: string;
  name: string;
  statuses: StatusRow[];
}
interface WorkflowLite {
  id: number;
  name: string;
  active: boolean;
}
interface ShowCondition {
  field: string;
  op: string;
  value: unknown;
}
interface ShowConditions {
  logic?: string;
  items?: ShowCondition[];
}
interface ButtonRow {
  id: number;
  label: string;
  color: string;
  targetStatusKey: string | null;
  scenarioId: number | null;
  workflowId: number | null;
  inMenu: boolean;
  silent: boolean;
  position: number;
  showConditions?: ShowConditions;
}

// тело создания/изменения кнопки
interface ButtonPayload {
  label: string;
  color: string;
  targetStatusKey: string | null;
  workflowId: number | null;
  scenarioId?: number | null;
  inMenu: boolean;
  silent: boolean;
  showConditions: ShowConditions;
}

// --- состояние ---
const meta = ref<ObjectTypeDetail | null>(null);
const workflows = ref<WorkflowLite[]>([]);
const buttons = ref<ButtonRow[]>([]);
const loading = ref(false);
const error = ref('');

const DEFAULT_COLOR = '#1f86c7';

function message(e: unknown): string {
  return e instanceof Error ? e.message : t('Непредвиденная ошибка');
}

async function load(): Promise<void> {
  loading.value = true;
  error.value = '';
  try {
    const key = encodeURIComponent(props.objectTypeKey);
    const [ot, wfs, btns] = await Promise.all([
      req<ObjectTypeDetail>(`/api/object-types/${key}`),
      req<WorkflowLite[]>('/api/workflows'),
      req<ButtonRow[]>(`/api/object-types/${key}/buttons`)
    ]);
    meta.value = ot;
    workflows.value = wfs;
    buttons.value = btns;
  } catch (e) {
    error.value = message(e);
  } finally {
    loading.value = false;
  }
}
watch(() => props.objectTypeKey, load, { immediate: true });

const statuses = computed<StatusRow[]>(() => meta.value?.statuses ?? []);

// --- справочники для таблицы ---
const statusNameByKey = computed<Record<string, string>>(() => {
  const map: Record<string, string> = {};
  for (const s of statuses.value) map[s.key] = s.name;
  return map;
});
const workflowNameById = computed<Record<number, string>>(() => {
  const map: Record<number, string> = {};
  for (const w of workflows.value) map[w.id] = w.active ? w.name : t('{v0} (выкл)', { v0: w.name });
  return map;
});

const DASH = '—';
function statusLabel(b: ButtonRow): string {
  if (b.targetStatusKey == null) return DASH;
  return statusNameByKey.value[b.targetStatusKey] ?? b.targetStatusKey;
}
function workflowLabel(b: ButtonRow): string {
  if (b.workflowId != null) {
    return workflowNameById.value[b.workflowId] ?? `#${b.workflowId}`;
  }
  if (b.scenarioId != null) {
    return t('устаревшее #{v0}', { v0: b.scenarioId });
  }
  return DASH;
}

// --- модалка создания/правки ---
interface ButtonForm {
  id: number | null;
  label: string;
  color: string;
  // храним пустую строку как «нет выбора», чтобы select был типобезопасен
  targetStatusKey: string;
  workflowId: string;
  inMenu: boolean;
  silent: boolean;
  // ключи статусов, на которых кнопка видна; пусто = видна всегда
  showStatusKeys: string[];
}
function emptyForm(): ButtonForm {
  return {
    id: null,
    label: '',
    color: DEFAULT_COLOR,
    targetStatusKey: '',
    workflowId: '',
    inMenu: true,
    silent: false,
    showStatusKeys: []
  };
}

// извлечь ключи статусов из условий показа (поддерживаем field='status', op='eq')
function statusKeysFromConditions(c: ShowConditions | undefined): string[] {
  if (!c?.items?.length) return [];
  return c.items
    .filter((i) => i.field === 'status' && i.op === 'eq' && typeof i.value === 'string')
    .map((i) => i.value as string);
}
const showModal = ref(false);
const form = reactive<ButtonForm>(emptyForm());
const saving = ref(false);

const isEdit = computed(() => form.id != null);
const modalTitle = computed(() => (isEdit.value ? t('Изменить кнопку') : t('Новая кнопка')));

// прокси для reka Select (строковый v-model; '' = «нет», поэтому используем 'none' как sentinel)
const NONE = 'none';
function statusSelectValue(): string {
  return form.targetStatusKey.length ? form.targetStatusKey : NONE;
}
function setTargetStatus(v: unknown): void {
  form.targetStatusKey = v === NONE || v == null ? '' : String(v);
}
function workflowSelectValue(): string {
  return form.workflowId.length ? form.workflowId : NONE;
}
function setWorkflow(v: unknown): void {
  form.workflowId = v === NONE || v == null ? '' : String(v);
}

function openCreate(): void {
  Object.assign(form, emptyForm());
  showModal.value = true;
}
function openEdit(b: ButtonRow): void {
  Object.assign(form, {
    id: b.id,
    label: b.label,
    color: b.color || DEFAULT_COLOR,
    targetStatusKey: b.targetStatusKey ?? '',
    workflowId: b.workflowId == null ? '' : String(b.workflowId),
    inMenu: b.inMenu,
    silent: b.silent,
    showStatusKeys: statusKeysFromConditions(b.showConditions)
  } satisfies ButtonForm);
  showModal.value = true;
}
function closeModal(): void {
  showModal.value = false;
}
const modalOpen = computed({
  get: () => showModal.value,
  set: (v: boolean) => { if (!v) closeModal(); else showModal.value = true; }
});

// кнопка обязана делать хотя бы одно: ставить статус ИЛИ запускать сценарий
const hasLabel = computed(() => form.label.trim().length > 0);
const hasAction = computed(
  () => form.targetStatusKey.trim().length > 0 || form.workflowId.trim().length > 0
);
const canSave = computed(() => hasLabel.value && hasAction.value);

function buildPayload(): ButtonPayload {
  const targetStatusKey = form.targetStatusKey.trim();
  const workflowRaw = form.workflowId.trim();
  const parsedWorkflowId = workflowRaw.length > 0 ? Number(workflowRaw) : null;
  const workflowId = parsedWorkflowId != null && Number.isFinite(parsedWorkflowId) ? parsedWorkflowId : null;
  const showConditions: ShowConditions = form.showStatusKeys.length
    ? { logic: 'OR', items: form.showStatusKeys.map((k) => ({ field: 'status', op: 'eq', value: k })) }
    : {};
  return {
    label: form.label.trim(),
    color: form.color,
    targetStatusKey: targetStatusKey.length > 0 ? targetStatusKey : null,
    workflowId,
    // Если сценарий явно сняли — обнуляем legacy scenarioId, чтобы не сработал старый fallback.
    ...(workflowId == null ? { scenarioId: null } : {}),
    inMenu: form.inMenu,
    silent: form.silent,
    showConditions
  };
}

// переключить статус в наборе «показывать на статусах»
function toggleShowStatus(key: string): void {
  const i = form.showStatusKeys.indexOf(key);
  if (i === -1) form.showStatusKeys = [...form.showStatusKeys, key];
  else form.showStatusKeys = form.showStatusKeys.filter((k) => k !== key);
}

async function submit(): Promise<void> {
  if (!canSave.value || saving.value) return;
  saving.value = true;
  try {
    const payload = buildPayload();
    if (form.id != null) {
      await req<ButtonRow>(`/api/buttons/${form.id}`, {
        method: 'PATCH',
        body: JSON.stringify(payload)
      });
    } else {
      const key = encodeURIComponent(props.objectTypeKey);
      await req<ButtonRow>(`/api/object-types/${key}/buttons`, {
        method: 'POST',
        body: JSON.stringify(payload)
      });
    }
    closeModal();
    await load();
  } catch (e) {
    toast.error(message(e));
  } finally {
    saving.value = false;
  }
}

// --- удаление (DELETE) ---
async function removeButton(b: ButtonRow): Promise<void> {
  if (!(await confirmAction(t('Удалить кнопку «{v0}»?', { v0: b.label }), {'effect': t('Кнопка действия исчезнет из интерфейса записей.'), 'scope': t('Выбранная кнопка; выполненные ранее действия не отменяются.'), 'undo': t('Настройте кнопку заново.')}))) return;
  try {
    await req<unknown>(`/api/buttons/${b.id}`, { method: 'DELETE' });
    await load();
  } catch (e) {
    toast.error(message(e));
  }
}
</script>

<template>
  <div class="mb-4 flex items-center gap-3">
    <h3 class="text-lg font-semibold text-foreground">{{ t('Кнопки') }}</h3>
    <span class="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">{{ buttons.length }}</span>
    <span v-if="loading" class="text-xs text-muted-foreground">{{ t('· загрузка…') }}</span>
    <div class="flex-1"></div>
    <Button type="button" variant="default" size="sm" @click="openCreate"><Plus class="size-4" /> {{ t('Кнопка') }}</Button>
  </div>

  <Banner v-if="error" tone="danger">
    {{ error }}
  </Banner>

  <div v-else class="rounded-card border bg-card shadow-card">
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{{ t('Кнопка') }}</TableHead>
          <TableHead>{{ t('Целевой статус') }}</TableHead>
          <TableHead>{{ t('Сценарий') }}</TableHead>
          <TableHead class="w-40">{{ t('Поведение') }}</TableHead>
          <TableHead class="w-28 text-right"></TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <TableRow v-for="b in buttons" :key="b.id">
          <TableCell>
            <span
              class="inline-block whitespace-nowrap rounded-full px-3 py-1 text-xs font-semibold text-white shadow-[inset_0_-1px_0_rgba(0,0,0,0.12)]"
              :style="{ background: b.color }"
            >{{ b.label }}</span>
          </TableCell>
          <TableCell :class="{ 'text-muted-foreground': b.targetStatusKey == null }">{{ statusLabel(b) }}</TableCell>
          <TableCell :class="{ 'text-muted-foreground': b.workflowId == null && b.scenarioId == null }">{{ workflowLabel(b) }}</TableCell>
          <TableCell>
            <div class="flex flex-wrap gap-1">
              <span v-if="b.inMenu" class="rounded-md bg-[oklch(0.62_0.13_255)] px-2 py-0.5 text-xs font-medium text-white">{{ t('в меню') }}</span>
              <span v-if="b.silent" class="rounded-md bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">{{ t('тихо') }}</span>
              <span v-if="!b.inMenu && !b.silent" class="text-muted-foreground">—</span>
            </div>
          </TableCell>
          <TableCell class="text-right whitespace-nowrap">
            <ButtonGroup :attached="false" class="gap-0.5" :aria-label="t('Действия с кнопкой {v0}', { v0: b.label })">
              <Button type="button" variant="ghost" size="icon-sm" :aria-label="t('Изменить кнопку')" @click="openEdit(b)"><Pencil class="size-4" /></Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                class="text-destructive hover:bg-[var(--v5b-destructive-soft-bg)] hover:text-[var(--v5b-destructive-soft-fg)]"
                :aria-label="t('Удалить кнопку')"
                @click="removeButton(b)"
              ><Trash2 class="size-4" /></Button>
            </ButtonGroup>
          </TableCell>
        </TableRow>
        <TableEmpty v-if="!buttons.length && !loading" :colspan="5"> {{ t('Кнопок пока нет. Создайте кнопку, чтобы менять статус или запускать сценарий прямо с карточки записи.') }} </TableEmpty>
      </TableBody>
    </Table>
  </div>

  <!-- модалка создания/правки кнопки -->
  <Dialog v-model:open="modalOpen">
    <DialogContent class="max-w-lg">
      <DialogHeader><DialogTitle>{{ modalTitle }}</DialogTitle></DialogHeader>

      <div class="flex flex-col gap-4">
        <!-- живой предпросмотр -->
        <div class="flex items-center gap-3 rounded-lg border border-border bg-muted/40 px-3 py-2.5">
          <span class="text-[11px] uppercase tracking-wide text-muted-foreground">{{ t('Предпросмотр') }}</span>
          <span
            class="inline-block whitespace-nowrap rounded-full px-3 py-1 text-xs font-semibold text-white shadow-[inset_0_-1px_0_rgba(0,0,0,0.12)]"
            :style="{ background: form.color }"
          >{{ form.label.trim() || t('Кнопка') }}</span>
        </div>

        <div class="flex flex-col gap-1.5">
          <Label>{{ t('Название') }}</Label>
          <Input v-model="form.label" :placeholder="t('Например, В работу')" />
        </div>

        <div class="flex flex-col gap-1.5">
          <Label>{{ t('Цвет') }}</Label>
          <input
            type="color"
            v-model="form.color"
            class="h-9 w-16 cursor-pointer rounded-md border border-input bg-transparent p-1"
          />
        </div>

        <div class="flex flex-col gap-1.5">
          <Label>{{ t('Целевой статус') }}</Label>
          <Select :model-value="statusSelectValue()" @update:model-value="setTargetStatus">
            <SelectTrigger><SelectValue :placeholder="t('— нет —')" /></SelectTrigger>
            <SelectContent>
              <SelectItem :value="NONE">{{ t('— нет —') }}</SelectItem>
              <SelectItem v-for="s in statuses" :key="s.key" :value="s.key">{{ s.name }}</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div class="flex flex-col gap-1.5">
          <Label>{{ t('Запустить сценарий') }}</Label>
          <Select :model-value="workflowSelectValue()" @update:model-value="setWorkflow">
            <SelectTrigger><SelectValue :placeholder="t('— нет —')" /></SelectTrigger>
            <SelectContent>
              <SelectItem :value="NONE">{{ t('— нет —') }}</SelectItem>
              <SelectItem v-for="wf in workflows" :key="wf.id" :value="String(wf.id)">
                {{ wf.active ? wf.name : t('{v0} (выкл)', { v0: wf.name }) }}
              </SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div class="flex flex-col gap-2">
          <label class="flex items-center gap-2 text-sm text-foreground">
            <input type="checkbox" v-model="form.inMenu" class="size-4 accent-primary" />
            <span>{{ t('Показывать в меню') }}</span>
          </label>
          <label class="flex items-center gap-2 text-sm text-foreground">
            <input type="checkbox" v-model="form.silent" class="size-4 accent-primary" />
            <span>{{ t('Не уведомлять') }}</span>
          </label>
        </div>

        <div v-if="statuses.length" class="flex flex-col gap-2">
          <Label>{{ t('Показывать на статусах') }}</Label>
          <ButtonGroup :attached="false" :aria-label="t('Показывать на статусах')" class="flex-wrap gap-2">
            <Button
              v-for="s in statuses"
              :key="s.key"
              type="button"
              variant="outline"
              size="xs"
              :selected="form.showStatusKeys.includes(s.key)"
              :aria-pressed="form.showStatusKeys.includes(s.key)"
              class="h-auto gap-2 rounded-full px-3 py-1 text-xs font-normal shadow-none select-none"
              :class="!form.showStatusKeys.includes(s.key) ? 'text-muted-foreground' : ''"
              @click="toggleShowStatus(s.key)"
            >
              <span class="size-2.5 rounded-full" :style="{ background: s.color }"></span>
              {{ s.name }}
            </Button>
          </ButtonGroup>
          <small class="text-[11px] text-muted-foreground">
            {{ form.showStatusKeys.length ? t('Кнопка видна только на выбранных статусах') : t('Пусто — кнопка видна на всех статусах') }}
          </small>
        </div>

        <Banner v-if="!hasAction" tone="warning" class="px-3 py-2 text-xs"> {{ t('Кнопка должна задавать целевой статус или запускать сценарий.') }} </Banner>
      </div>

      <DialogFooter>
        <Button type="button" variant="outline" size="default" @click="closeModal">{{ t('Отмена') }}</Button>
        <Button type="button" variant="default" size="default" :disabled="!canSave || saving" @click="submit">
          {{ saving ? t('Сохранение…') : t('Сохранить') }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
