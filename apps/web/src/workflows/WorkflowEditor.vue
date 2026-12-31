<script setup lang="ts">
// Редактор одного workflow: имя, триггер, последовательность шагов (с ветвлениями),
// переключатель active, сохранение (POST/PATCH), ручной запуск и история запусков.
// Ходим через authed `req` из '@/http' напрямую (НЕ api.ts).
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { req } from '../http';
import { confirmAction } from '@/lib/action-help';
import { toast } from '@/components/ui/sonner';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { SegmentedControl, type SegmentedOption } from '@/components/ui/segmented-control';
import { Toolbar } from '@/components/ui/toolbar';
import {
  ArrowLeft, Plus, Save, Play, Workflow as WorkflowIcon, Loader2,
} from '@/components/icons';
import StepCard from './StepCard.vue';
import RunsList from './RunsList.vue';
import TriggerEditor from './TriggerEditor.vue';
import {
  emptyTrigger, newStep, generateStepId, validateWorkflowSteps,
  type Workflow, type WorkflowInput, type WorkflowRun, type WfTrigger, type WfTriggerType,
  type WfStep, type KeyName, type FieldMeta, type ObjectTypeMeta,
} from './workflow-types';
import { t as tr } from '@/i18n';

const props = defineProps<{ workflow: Workflow | null }>();
const emit = defineEmits<{ (e: 'back'): void; (e: 'saved'): void }>();

// --- форма (локальная иммутабельная модель) ---
const name = ref('');
const trigger = ref<WfTrigger>(emptyTrigger());
const steps = ref<WfStep[]>([]);
const active = ref(false);
const initialSnapshot = ref('');

function formSnapshot(): string {
  return JSON.stringify({
    name: name.value,
    trigger: trigger.value,
    steps: steps.value,
    active: active.value,
  });
}

const isDirty = computed(() => initialSnapshot.value !== '' && formSnapshot() !== initialSnapshot.value);

const saving = ref(false);
const running = ref(false);
const manualRecordId = ref('');
const validationAttempted = ref(false);

// --- справочники для селектов ---
const objectTypes = ref<KeyName[]>([]);
const statuses = ref<KeyName[]>([]);
const fields = ref<FieldMeta[]>([]);
const loadingMeta = ref(false);

// --- история запусков ---
const tab = ref<'editor' | 'runs'>('editor');
const runs = ref<WorkflowRun[]>([]);
const loadingRuns = ref(false);

const isNew = computed(() => props.workflow == null);
const editorTitle = computed(() => (isNew.value ? tr('Новый сценарий') : tr('Редактор сценария')));
const tabOptions = computed<SegmentedOption<'editor' | 'runs'>[]>(() => [
  { value: 'editor', label: tr('Конструктор') },
  {
    value: 'runs',
    label: tr('История запусков'),
    disabled: isNew.value,
    title: isNew.value ? tr('Сохраните сценарий, чтобы увидеть историю') : undefined,
  },
]);

function message(e: unknown): string {
  return e instanceof Error ? e.message : tr('Непредвиденная ошибка');
}

// инициализация формы из props (или пустой при создании)
function initForm(): void {
  const wf = props.workflow;
  if (wf) {
    name.value = wf.name;
    trigger.value = { ...wf.trigger };
    steps.value = wf.steps.map(cloneStep);
    active.value = wf.active;
  } else {
    name.value = '';
    trigger.value = emptyTrigger();
    steps.value = [];
    active.value = false;
  }
  tab.value = 'editor';
  validationAttempted.value = false;
  initialSnapshot.value = formSnapshot();
}

// глубокое иммутабельное копирование шага (включая ветку then и config.conditions), c сохранением id
function cloneStep(step: WfStep): WfStep {
  const config: Record<string, unknown> = { ...step.config };
  if (Array.isArray(config.value)) {
    config.value = [...config.value];
  }
  const rawCond = config.conditions;
  if (rawCond && typeof rawCond === 'object' && !Array.isArray(rawCond)) {
    const c = rawCond as { logic?: unknown; items?: unknown };
    config.conditions = {
      logic: c.logic === 'OR' ? 'OR' : 'AND',
      items: Array.isArray(c.items)
        ? c.items.map((item) => (item && typeof item === 'object' ? { ...(item as Record<string, unknown>) } : item))
        : [],
    };
  }
  const base: WfStep = {
    id: step.id || generateStepId(),
    type: step.type,
    config,
  };
  if (step.type === 'if') {
    return { ...base, then: (step.then ?? []).map(cloneStep) };
  }
  return base;
}

// --- загрузка статусов/полей для выбранного типа объекта ---
async function loadTypeMeta(key: string | null | undefined): Promise<void> {
  if (!key) {
    statuses.value = [];
    fields.value = [];
    return;
  }
  loadingMeta.value = true;
  try {
    const meta = await req<ObjectTypeMeta>(`/api/object-types/${encodeURIComponent(key)}`);
    statuses.value = (meta.statuses ?? []).map((s) => ({ key: s.key, name: s.name }));
    fields.value = (meta.fields ?? []).map((f) => ({
      key: f.key,
      name: f.name,
      type: f.type,
      options: f.options ?? null,
    }));
  } catch (e) {
    // мягко: селекты упадут на текстовый ввод, ошибку не блокируем редактор
    statuses.value = [];
    fields.value = [];
    toast.error(message(e));
  } finally {
    loadingMeta.value = false;
  }
}

async function loadObjectTypes(): Promise<void> {
  try {
    const list = await req<{ key: string; name: string }[]>('/api/object-types');
    objectTypes.value = list.map((t) => ({ key: t.key, name: t.name }));
  } catch (e) {
    toast.error(message(e));
  }
}

/*
 * История запусков грузится страницами.
 *
 * Счётчик раньше показывал длину загруженного куска — «Всего запусков: 50» при
 * трёх сотнях в журнале, — а старые запуски были недостижимы. Теперь общее
 * число приходит с сервера, а «Показать ещё» дочитывает следующую страницу.
 */
const RUNS_PAGE = 50;
const runsTotal = ref(0);

async function loadRuns(more = false): Promise<void> {
  if (!props.workflow) {
    runs.value = [];
    runsTotal.value = 0;
    return;
  }
  loadingRuns.value = true;
  try {
    const offset = more ? runs.value.length : 0;
    const res = await req<{ data: WorkflowRun[]; meta: { total: number } }>(
      `/api/workflows/${props.workflow.id}/runs?limit=${RUNS_PAGE}&offset=${offset}`,
    );
    runs.value = more ? [...runs.value, ...res.data] : res.data;
    runsTotal.value = res.meta.total;
  } catch (e) {
    toast.error(message(e));
  } finally {
    loadingRuns.value = false;
  }
}

function onBeforeUnload(e: BeforeUnloadEvent): void {
  if (!isDirty.value) return;
  e.preventDefault();
  e.returnValue = '';
}

onMounted(async () => {
  window.addEventListener('beforeunload', onBeforeUnload);
  initForm();
  await loadObjectTypes();
  await loadTypeMeta(trigger.value.objectTypeKey);
});

onBeforeUnmount(() => {
  window.removeEventListener('beforeunload', onBeforeUnload);
});

watch(
  () => props.workflow,
  () => {
    initForm();
    loadTypeMeta(trigger.value.objectTypeKey);
  },
);

watch(tab, (t) => {
  if (t === 'runs') loadRuns();
});

// --- триггер: иммутабельные правки ---
function changeTriggerType(type: WfTriggerType): void {
  if (type === 'record_event') {
    trigger.value = { type, objectTypeKey: trigger.value.objectTypeKey ?? null, event: 'created', cron: null };
    loadTypeMeta(trigger.value.objectTypeKey);
  } else if (type === 'schedule') {
    trigger.value = { type, objectTypeKey: null, event: null, cron: trigger.value.cron ?? '*/5 * * * *' };
  } else {
    trigger.value = { type, objectTypeKey: null, event: null, cron: null };
  }
}
// обновление параметров триггера из TriggerEditor; при смене типа объекта
// подгружаем справочники статусов/полей для шагов
function onTriggerUpdate(next: WfTrigger): void {
  const prevKey = trigger.value.objectTypeKey ?? null;
  trigger.value = next;
  const nextKey = next.objectTypeKey ?? null;
  if (nextKey !== prevKey) loadTypeMeta(nextKey);
}

// --- шаги: иммутабельные операции верхнего уровня ---
function addStep(): void {
  steps.value = [...steps.value, newStep()];
}
function updateStep(index: number, step: WfStep): void {
  steps.value = steps.value.map((s, i) => (i === index ? step : s));
}
async function removeStep(index: number): Promise<void> {
  const step = steps.value[index];
  if (!step) return;
  const isBranch = step.type === 'if';
  const nestedCount = isBranch ? (step.then?.length ?? 0) : 0;
  const confirmed = await confirmAction(
    isBranch ? tr('Удалить условие (шаг #{v0})?', { v0: index + 1 }) : tr('Удалить шаг #{v0}?', { v0: index + 1 }),
    {
      effect: isBranch && nestedCount > 0
        ? tr('Будет удалён блок условия вместе со всеми вложенными шагами ветки ({v0} шт.).', { v0: nestedCount })
        : isBranch
          ? tr('Блок условия и его ветка будут удалены из сценария.')
          : tr('Шаг и его настройки будут удалены из сценария.'),
      scope: tr('Только текущий черновик в редакторе до сохранения сценария.'),
      undo: tr('Восстановления шага нет. Если не сохранять изменения и вернуться к списку, прежняя версия сценария не изменится.'),
    },
    { confirmLabel: tr('Удалить'), destructive: true },
  );
  if (!confirmed) return;
  steps.value = steps.value.filter((_, i) => i !== index);
}

async function handleBack(): Promise<void> {
  if (isDirty.value) {
    const leave = await confirmAction(
      tr('Выйти без сохранения изменений?'),
      {
        effect: tr('Все несохранённые правки сценария будут потеряны.'),
        scope: tr('Изменения названия, триггера, активности и шагов в текущем редакторе.'),
        undo: tr('Нажмите «Отмена», чтобы остаться в редакторе и сохранить сценарий.'),
      },
      { confirmLabel: tr('Выйти без сохранения'), destructive: true },
    );
    if (!leave) return;
  }
  emit('back');
}
function moveStep(index: number, direction: -1 | 1): void {
  const target = index + direction;
  if (target < 0 || target >= steps.value.length) return;
  const next = [...steps.value];
  const a = next[index];
  const b = next[target];
  if (!a || !b) return;
  next[index] = b;
  next[target] = a;
  steps.value = next;
}

// --- валидация и сохранение ---
const canSave = computed(() => name.value.trim().length > 0 && !saving.value);
const stepValidation = computed(() => validateWorkflowSteps(steps.value));
const triggerError = computed(() =>
  trigger.value.type === 'schedule' && !trigger.value.cron?.trim()
    ? tr('Триггер: укажите cron-расписание')
    : '',
);
const validationMessages = computed(() => [
  ...(triggerError.value ? [triggerError.value] : []),
  ...stepValidation.value.messages,
]);
const visibleStepErrors = computed<Record<string, string[]>>(() =>
  validationAttempted.value ? stepValidation.value.byStepId : {},
);

function buildPayload(): WorkflowInput {
  return {
    name: name.value.trim(),
    trigger: { ...trigger.value },
    steps: steps.value.map(cloneStep),
    active: active.value,
  };
}

async function save(): Promise<void> {
  if (!canSave.value) {
    if (!name.value.trim()) toast.error(tr('Имя сценария не может быть пустым'));
    return;
  }
  validationAttempted.value = true;
  if (validationMessages.value.length > 0) {
    tab.value = 'editor';
    const [first, ...rest] = validationMessages.value;
    toast.error(rest.length ? tr('Нельзя сохранить сценарий: {v0} (и ещё {v1})', { v0: first, v1: rest.length }) : tr('Нельзя сохранить сценарий: {v0}', { v0: first }));
    return;
  }
  saving.value = true;
  try {
    const payload = buildPayload();
    if (props.workflow) {
      await req<Workflow>(`/api/workflows/${props.workflow.id}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      toast.success(tr('Сценарий сохранён'));
    } else {
      await req<Workflow>('/api/workflows', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      toast.success(tr('Сценарий создан'));
    }
    validationAttempted.value = false;
    initialSnapshot.value = formSnapshot();
    emit('saved');
  } catch (e) {
    toast.error(message(e));
  } finally {
    saving.value = false;
  }
}

// --- ручной запуск (доступен только для уже сохранённого workflow) ---
async function runManually(): Promise<void> {
  if (!props.workflow || running.value) return;
  running.value = true;
  try {
    const rawId = manualRecordId.value.trim();
    const parsedId = rawId ? Number(rawId) : undefined;
    if (rawId && (!Number.isInteger(parsedId) || (parsedId ?? 0) <= 0)) {
      toast.error(tr('ID записи должен быть положительным целым числом'));
      return;
    }
    const body = parsedId ? JSON.stringify({ recordId: parsedId }) : JSON.stringify({});
    await req<WorkflowRun>(`/api/workflows/${props.workflow.id}/run`, {
      method: 'POST',
      body,
    });
    toast.success(tr('Сценарий запущен'));
    tab.value = 'runs';
    await loadRuns();
  } catch (e) {
    toast.error(message(e));
  } finally {
    running.value = false;
  }
}

const showRecordIdInput = computed(() => trigger.value.type === 'record_event' || trigger.value.type === 'manual');
</script>

<template>
  <div class="flex flex-col gap-4">
    <!-- шапка редактора -->
    <Toolbar variant="plain" :aria-label="tr('Действия редактора сценария')" class="gap-3">
      <Button type="button" variant="ghost" size="sm" @click="handleBack">
        <ArrowLeft class="size-4" /> {{ tr('К списку') }} </Button>
      <h3 class="flex items-center gap-2 text-lg font-semibold text-foreground">
        <WorkflowIcon class="size-5 text-primary" /> {{ editorTitle }}
      </h3>
      <div class="flex-1"></div>
      <Button v-if="!isNew" type="button" variant="outline" size="sm" :disabled="running" @click="runManually">
        <Loader2 v-if="running" class="size-4 animate-spin" />
        <Play v-else class="size-4" /> {{ tr('Запустить вручную') }} </Button>
      <Button type="button" variant="default" size="default" :disabled="!canSave" @click="save">
        <Save class="size-4" /> {{ saving ? tr('Сохранение…') : tr('Сохранить') }}
      </Button>
    </Toolbar>

    <!-- вкладки редактор / история -->
    <SegmentedControl
      v-model="tab"
      :options="tabOptions"
      mode="tab"
      size="default"
      :aria-label="tr('Раздел редактора сценария')"
      class="self-start [&>button]:disabled:pointer-events-auto"
    />

    <!-- ВКЛАДКА: конструктор -->
    <template v-if="tab === 'editor'">
      <!-- имя + active -->
      <Card>
        <CardContent class="flex flex-col gap-4 pt-6">
          <div class="flex flex-col gap-1.5">
            <Label>{{ tr('Название сценария') }}</Label>
            <Input v-model="name" :placeholder="tr('Например, Автозакрытие просроченных задач')" />
          </div>
          <label class="inline-flex min-h-6 cursor-pointer items-center gap-2 text-sm text-foreground">
            <Checkbox :model-value="active" @update:model-value="(v) => { active = v === true; }" />
            <span>{{ tr('Сценарий активен (срабатывает автоматически по триггеру)') }}</span>
          </label>
        </CardContent>
      </Card>

      <!-- БЛОК: триггер -->
      <TriggerEditor
        :trigger="trigger"
        :object-types="objectTypes"
        @change-type="changeTriggerType"
        @update="onTriggerUpdate"
      />

      <!-- БЛОК: шаги -->
      <Card>
        <CardHeader>
          <CardTitle class="flex items-center gap-2 text-base">
            <span class="size-2 rounded-full bg-[var(--chart-positive)]"></span> {{ tr('Шаги') }} <span class="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">{{ steps.length }}</span>
            <span v-if="loadingMeta" class="text-xs font-normal text-muted-foreground">{{ tr('· загрузка справочников…') }}</span>
          </CardTitle>
        </CardHeader>
        <CardContent class="flex flex-col gap-3">
          <Banner
            v-if="validationAttempted && validationMessages.length"
            tone="danger"
            :title="tr('Заполните обязательные поля перед сохранением:')"
          >
            <ul class="mt-1 list-disc space-y-0.5 pl-5">
              <li v-for="msg in validationMessages" :key="msg">{{ msg }}</li>
            </ul>
          </Banner>

          <div v-if="!steps.length" class="rounded-lg border border-dashed border-border bg-muted/30 px-3 py-8 text-center text-sm text-muted-foreground"> {{ tr('Шагов пока нет. Добавьте первый шаг — действие, которое выполнит сценарий.') }} </div>

          <StepCard
            v-for="(step, i) in steps"
            :key="step.id"
            :step="step"
            :index="i"
            :total="steps.length"
            :depth="0"
            :statuses="statuses"
            :object-types="objectTypes"
            :fields="fields"
            :errors-by-step="visibleStepErrors"
            @update="updateStep(i, $event)"
            @remove="removeStep(i)"
            @move="moveStep(i, $event)"
          />

          <Button type="button" variant="outline" size="sm" class="self-start" @click="addStep">
            <Plus class="size-4" /> {{ tr('Добавить шаг') }} </Button>
        </CardContent>
      </Card>

      <!-- ручной запуск с recordId (для record_event) -->
      <Card v-if="!isNew && showRecordIdInput">
        <CardContent class="flex flex-col gap-3 pt-6">
          <Label>{{ tr('Ручной запуск на конкретной записи (необязательно)') }}</Label>
          <div class="flex gap-2">
            <Input v-model="manualRecordId" :placeholder="tr('ID записи, напр. 42')" class="max-w-xs" />
            <Button type="button" variant="outline" size="default" :disabled="running" @click="runManually">
              <Loader2 v-if="running" class="size-4 animate-spin" />
              <Play v-else class="size-4" /> {{ tr('Запустить') }} </Button>
          </div>
          <p class="text-xs text-muted-foreground"> {{ tr('Для триггера «Событие записи» можно указать запись, на которой выполнить сценарий вручную.') }} </p>
        </CardContent>
      </Card>
    </template>

    <!-- ВКЛАДКА: история запусков -->
    <template v-else>
      <div class="flex items-center gap-2">
        <span class="text-sm text-muted-foreground"> {{ tr('Всего запусков:') }} {{ runsTotal }}<template v-if="runs.length < runsTotal"> {{ tr('· показано') }} {{ runs.length }}</template>
        </span>
        <div class="flex-1"></div>
        <Button type="button" variant="outline" size="sm" :disabled="loadingRuns" @click="loadRuns(false)">{{ tr('Обновить') }}</Button>
      </div>
      <RunsList :runs="runs" :loading="loadingRuns" />
      <div v-if="runs.length < runsTotal" class="flex justify-center">
        <Button type="button" variant="outline" size="sm" :disabled="loadingRuns" @click="loadRuns(true)"> {{ tr('Показать ещё') }} {{ Math.min(RUNS_PAGE, runsTotal - runs.length) }}
        </Button>
      </div>
    </template>
  </div>
</template>
