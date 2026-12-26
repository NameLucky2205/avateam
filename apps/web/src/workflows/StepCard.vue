<script setup lang="ts">
// Карточка одного шага workflow. Рекурсивна: ветка `if` содержит вложенные
// StepCard через then[]. Все правки иммутабельны — наверх эмитится новый объект.
import { computed } from 'vue';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { ChevronUp, ChevronDown, X, Plus, CornerDownRight } from '@/components/icons';
import {
  STEP_TYPES,
  IF_OPERATORS,
  IF_VALUELESS_OPERATORS,
  HTTP_METHODS,
  defaultConfigFor,
  configStr,
  configBool,
  readIfConditions,
  newStep,
  stepTypeMeta,
  type WfStep,
  type WfStepType,
  type IfConditionItem,
  type IfConditions,
  type KeyName,
} from './workflow-types';

const props = defineProps<{
  step: WfStep;
  index: number;
  total: number;
  depth: number;
  statuses: KeyName[];
  objectTypes: KeyName[];
  fields: KeyName[];
  errorsByStep?: Record<string, string[]>;
}>();

const emit = defineEmits<{
  (e: 'update', step: WfStep): void;
  (e: 'remove'): void;
  (e: 'move', direction: -1 | 1): void;
}>();

const meta = computed(() => stepTypeMeta(props.step.type));
const isFirst = computed(() => props.index === 0);
const isLast = computed(() => props.index === props.total - 1);
const stepErrors = computed(() => props.errorsByStep?.[props.step.id] ?? []);
const hasError = computed(() => stepErrors.value.length > 0);
const errorId = computed(() => `step-error-${props.step.id}`);
const errorDescribedBy = computed(() => (hasError.value ? errorId.value : undefined));

// смена типа шага: сбрасываем config на дефолтный, ветку then заводим только для if
function changeType(type: WfStepType): void {
  const next: WfStep =
    type === 'if'
      ? { id: props.step.id, type, config: defaultConfigFor(type), then: props.step.then ?? [] }
      : { id: props.step.id, type, config: defaultConfigFor(type) };
  emit('update', next);
}

// иммутабельная правка одного ключа config
function patchConfig(key: string, value: unknown): void {
  emit('update', { ...props.step, config: { ...props.step.config, [key]: value } });
}

function fromInput(event: unknown): string {
  return typeof event === 'string' ? event : String(event ?? '');
}

const fieldKeyValue = computed(() => configStr(props.step.config, 'fieldKey') || configStr(props.step.config, 'field'));
const httpMethodValue = computed(() => (configStr(props.step.config, 'method') || 'POST').toUpperCase());
const useLastAiDraftValue = computed(() => configBool(props.step.config, 'useLastAiDraft'));

// --- условия для шага if (совместимо с config.conditions и прежним плоским форматом) ---
const ifConditions = computed<IfConditions>(() => readIfConditions(props.step.config));

function emitConditions(next: IfConditions): void {
  emit('update', { ...props.step, config: { conditions: next } });
}
function setConditionLogic(logic: 'AND' | 'OR'): void {
  emitConditions({ ...ifConditions.value, logic });
}
function patchConditionItem(ci: number, patch: Partial<IfConditionItem>): void {
  const items = ifConditions.value.items.map((item, i) => (i === ci ? { ...item, ...patch } : item));
  emitConditions({ ...ifConditions.value, items });
}
function addConditionItem(): void {
  emitConditions({
    ...ifConditions.value,
    items: [...ifConditions.value.items, { field: '', op: 'eq', value: '' }],
  });
}
function removeConditionItem(ci: number): void {
  const remaining = ifConditions.value.items.filter((_, i) => i !== ci);
  emitConditions({
    ...ifConditions.value,
    items: remaining.length ? remaining : [{ field: '', op: 'eq', value: '' }],
  });
}
function needsValueForOp(op: string): boolean {
  return !IF_VALUELESS_OPERATORS.has(op);
}

// --- вложенные шаги ветки then (только для if) ---
const thenSteps = computed<WfStep[]>(() => props.step.then ?? []);

function addThenStep(): void {
  emit('update', { ...props.step, then: [...thenSteps.value, newStep()] });
}
function updateThenStep(childIndex: number, child: WfStep): void {
  const next = thenSteps.value.map((s, i) => (i === childIndex ? child : s));
  emit('update', { ...props.step, then: next });
}
function removeThenStep(childIndex: number): void {
  const next = thenSteps.value.filter((_, i) => i !== childIndex);
  emit('update', { ...props.step, then: next });
}
function moveThenStep(childIndex: number, direction: -1 | 1): void {
  const target = childIndex + direction;
  if (target < 0 || target >= thenSteps.value.length) return;
  const next = [...thenSteps.value];
  const a = next[childIndex];
  const b = next[target];
  if (!a || !b) return;
  next[childIndex] = b;
  next[target] = a;
  emit('update', { ...props.step, then: next });
}
</script>

<template>
  <div
    class="rounded-card border bg-card p-3 shadow-card"
    :class="hasError ? 'border-[var(--tone-danger-border)] ring-1 ring-[var(--tone-danger-border)]' : 'border-border'"
  >
    <!-- заголовок: номер + тип + перемещение/удаление -->
    <div class="mb-3 flex items-center gap-2">
      <span class="flex size-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-semibold text-primary">
        {{ index + 1 }}
      </span>
      <component :is="meta?.icon" v-if="meta" class="size-4 shrink-0 text-primary" />
      <Select :model-value="step.type" @update:model-value="(v) => changeType(String(v) as WfStepType)">
        <SelectTrigger aria-label="Тип шага" class="min-w-[180px] flex-1">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem v-for="t in STEP_TYPES" :key="t.value" :value="t.value">{{ t.label }}</SelectItem>
        </SelectContent>
      </Select>
      <div class="flex shrink-0 items-center">
        <Button
          variant="ghost" size="sm" type="button" class="px-2 text-muted-foreground"
          :disabled="isFirst" title="Вверх" @click="emit('move', -1)"
        >
          <ChevronUp class="size-4" />
        </Button>
        <Button
          variant="ghost" size="sm" type="button" class="px-2 text-muted-foreground"
          :disabled="isLast" title="Вниз" @click="emit('move', 1)"
        >
          <ChevronDown class="size-4" />
        </Button>
        <Button
          variant="ghost" size="sm" type="button"
          class="px-2 text-destructive hover:text-destructive" title="Удалить шаг"
          @click="emit('remove')"
        >
          <X class="size-4" />
        </Button>
      </div>
    </div>

    <p v-if="meta" class="mb-3 text-xs text-muted-foreground">{{ meta.hint }}</p>

    <!-- set_status -->
    <div v-if="step.type === 'set_status'" class="flex flex-col gap-1.5">
      <Label>Новый статус</Label>
      <Select
        v-if="statuses.length"
        :model-value="configStr(step.config, 'statusKey') || undefined"
        @update:model-value="(v) => patchConfig('statusKey', String(v))"
      >
        <SelectTrigger
          aria-label="Новый статус"
          class="w-full"
          :class="hasError && !configStr(step.config, 'statusKey').trim() ? 'border-[var(--tone-danger-border)]' : ''"
          :aria-invalid="hasError && !configStr(step.config, 'statusKey').trim()"
          :aria-describedby="hasError && !configStr(step.config, 'statusKey').trim() ? errorId : undefined"
        >
          <SelectValue placeholder="— статус —" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem v-for="st in statuses" :key="st.key" :value="st.key">{{ st.name }}</SelectItem>
        </SelectContent>
      </Select>
      <Input
        v-else
        :model-value="configStr(step.config, 'statusKey')"
        :aria-invalid="hasError && !configStr(step.config, 'statusKey').trim()"
        :aria-describedby="hasError && !configStr(step.config, 'statusKey').trim() ? errorId : undefined"
        placeholder="ключ статуса, напр. done"
        @update:model-value="patchConfig('statusKey', fromInput($event))"
      />
    </div>

    <!-- set_field -->
    <div v-else-if="step.type === 'set_field'" class="flex flex-col gap-3">
      <div class="flex flex-col gap-1.5">
        <Label>Поле</Label>
        <Select
          v-if="fields.length"
          :model-value="fieldKeyValue || undefined"
          @update:model-value="(v) => patchConfig('fieldKey', String(v))"
        >
          <SelectTrigger
            aria-label="Поле"
            class="w-full"
            :class="hasError && !fieldKeyValue.trim() ? 'border-[var(--tone-danger-border)]' : ''"
            :aria-invalid="hasError && !fieldKeyValue.trim()"
            :aria-describedby="hasError && !fieldKeyValue.trim() ? errorId : undefined"
          >
            <SelectValue placeholder="— поле —" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem v-for="f in fields" :key="f.key" :value="f.key">{{ f.name }}</SelectItem>
          </SelectContent>
        </Select>
        <Input
          v-else
          :model-value="fieldKeyValue"
          :aria-invalid="hasError && !fieldKeyValue.trim()"
          :aria-describedby="hasError && !fieldKeyValue.trim() ? errorId : undefined"
          placeholder="ключ поля, напр. priority"
          @update:model-value="patchConfig('fieldKey', fromInput($event))"
        />
      </div>
      <div class="flex flex-col gap-1.5">
        <Label>Значение</Label>
        <Input
          :model-value="configStr(step.config, 'value')"
          placeholder="Новое значение поля"
          @update:model-value="patchConfig('value', fromInput($event))"
        />
        <p class="text-xs text-muted-foreground">
          Доступны подстановки: <code class="rounded bg-muted px-1" v-pre>{{title}}</code> ·
          <code class="rounded bg-muted px-1" v-pre>{{id}}</code> ·
          <code class="rounded bg-muted px-1" v-pre>{{status}}</code>
        </p>
      </div>
    </div>

    <!-- add_comment -->
    <div v-else-if="step.type === 'add_comment'" class="flex flex-col gap-1.5">
      <Label>Текст комментария</Label>
      <Textarea
        :model-value="configStr(step.config, 'text')"
        :aria-invalid="hasError && !configStr(step.config, 'text').trim()"
        :aria-describedby="hasError && !configStr(step.config, 'text').trim() ? errorId : undefined"
        rows="3"
        placeholder="Текст комментария"
        @update:model-value="patchConfig('text', fromInput($event))"
      />
      <p class="text-xs text-muted-foreground">
        Доступны подстановки: <code class="rounded bg-muted px-1" v-pre>{{title}}</code> ·
        <code class="rounded bg-muted px-1" v-pre>{{id}}</code> ·
        <code class="rounded bg-muted px-1" v-pre>{{status}}</code>
      </p>
    </div>

    <!-- create_record -->
    <div v-else-if="step.type === 'create_record'" class="flex flex-col gap-3">
      <div class="flex flex-col gap-1.5">
        <Label>Тип объекта</Label>
        <Select
          v-if="objectTypes.length"
          :model-value="configStr(step.config, 'objectTypeKey') || undefined"
          @update:model-value="(v) => patchConfig('objectTypeKey', String(v))"
        >
          <SelectTrigger
            aria-label="Тип объекта"
            class="w-full"
            :class="hasError && !configStr(step.config, 'objectTypeKey').trim() ? 'border-[var(--tone-danger-border)]' : ''"
            :aria-invalid="hasError && !configStr(step.config, 'objectTypeKey').trim()"
            :aria-describedby="hasError && !configStr(step.config, 'objectTypeKey').trim() ? errorId : undefined"
          >
            <SelectValue placeholder="— тип объекта —" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem v-for="ot in objectTypes" :key="ot.key" :value="ot.key">{{ ot.name }}</SelectItem>
          </SelectContent>
        </Select>
        <Input
          v-else
          :model-value="configStr(step.config, 'objectTypeKey')"
          :aria-invalid="hasError && !configStr(step.config, 'objectTypeKey').trim()"
          :aria-describedby="hasError && !configStr(step.config, 'objectTypeKey').trim() ? errorId : undefined"
          placeholder="ключ типа, напр. task"
          @update:model-value="patchConfig('objectTypeKey', fromInput($event))"
        />
      </div>
      <div class="flex flex-col gap-1.5">
        <Label>Заголовок записи</Label>
        <Input
          :model-value="configStr(step.config, 'title')"
          :aria-invalid="hasError && !configStr(step.config, 'title').trim()"
          :aria-describedby="hasError && !configStr(step.config, 'title').trim() ? errorId : undefined"
          placeholder="Заголовок новой записи"
          @update:model-value="patchConfig('title', fromInput($event))"
        />
      </div>
      <label class="inline-flex min-h-6 cursor-pointer items-center gap-2 text-sm text-foreground">
        <Checkbox
          :model-value="configBool(step.config, 'parentFromTrigger')"
          @update:model-value="(v) => patchConfig('parentFromTrigger', v === true)"
        />
        <span>Создать как подзадачу текущей записи</span>
      </label>
      <template v-if="configStr(step.config, 'objectTypeKey') === 'task'">
        <div class="flex flex-col gap-1.5">
          <Label>Исполнители (ID пользователей через запятую)</Label>
          <Input
            :model-value="configStr(step.config, 'assigneeIds')"
            :aria-invalid="hasError && !configStr(step.config, 'assigneeIds').trim()"
            :aria-describedby="errorDescribedBy"
            placeholder="Например, 12, 34"
            @update:model-value="patchConfig('assigneeIds', fromInput($event))"
          />
        </div>
        <div class="flex flex-col gap-1.5">
          <Label>Срок задачи</Label>
          <Input
            type="date"
            :model-value="configStr(step.config, 'dueAt')"
            :aria-invalid="hasError && !configStr(step.config, 'dueAt').trim()"
            :aria-describedby="errorDescribedBy"
            @update:model-value="patchConfig('dueAt', fromInput($event))"
          />
        </div>
        <p class="text-xs text-muted-foreground">Постановщик: инициатор запуска или создатель сценария.</p>
      </template>
    </div>

    <!-- http_request -->
    <div v-else-if="step.type === 'http_request'" class="flex flex-col gap-3">
      <div class="flex flex-col gap-1.5">
        <Label>Метод</Label>
        <Select :model-value="httpMethodValue" @update:model-value="(v) => patchConfig('method', String(v))">
          <SelectTrigger aria-label="Метод" class="w-36">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem v-for="m in HTTP_METHODS" :key="m" :value="m">{{ m }}</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <div class="flex flex-col gap-1.5">
        <Label>URL</Label>
        <Input
          :model-value="configStr(step.config, 'url')"
          :aria-invalid="hasError"
          :aria-describedby="errorDescribedBy"
          placeholder="https://example.com/webhook"
          class="font-mono text-sm"
          @update:model-value="patchConfig('url', fromInput($event))"
        />
      </div>
      <div v-if="httpMethodValue !== 'GET'" class="flex flex-col gap-1.5">
        <Label>Тело запроса (необязательно)</Label>
        <Textarea
          :model-value="configStr(step.config, 'bodyTemplate')"
          rows="2"
          class="font-mono text-xs"
          placeholder='{"id": "{{id}}", "title": "{{title}}"}'
          @update:model-value="patchConfig('bodyTemplate', fromInput($event))"
        />
      </div>
    </div>

    <!-- ai_agent -->
    <div v-else-if="step.type === 'ai_agent'" class="flex flex-col gap-3">
      <div class="flex flex-col gap-1.5">
        <Label>ID агента</Label>
        <Input
          :model-value="configStr(step.config, 'agentId')"
          placeholder="идентификатор ИИ-агента"
          @update:model-value="patchConfig('agentId', fromInput($event))"
        />
      </div>
      <div class="flex flex-col gap-1.5">
        <Label>Промпт</Label>
        <Textarea
          :model-value="configStr(step.config, 'prompt')"
          :aria-invalid="hasError && !configStr(step.config, 'prompt').trim()"
          :aria-describedby="hasError && !configStr(step.config, 'prompt').trim() ? errorId : undefined"
          rows="3"
          placeholder="Что агент должен сделать с записью"
          @update:model-value="patchConfig('prompt', fromInput($event))"
        />
      </div>
    </div>

    <!-- ai_draft_comment -->
    <div v-else-if="step.type === 'ai_draft_comment'" class="flex flex-col gap-1.5">
      <Label>Промпт (необязательно)</Label>
      <Textarea
        :model-value="configStr(step.config, 'prompt')"
        rows="3"
        placeholder="Подсказка для ИИ, как составить черновик ответа (пусто — стандартный промпт)"
        @update:model-value="patchConfig('prompt', fromInput($event))"
      />
      <p class="text-xs text-muted-foreground">
        Черновик сохранится комментарием в записи и будет доступен следующему шагу «Ответить в канал».
      </p>
    </div>

    <!-- channel_reply -->
    <div v-else-if="step.type === 'channel_reply'" class="flex flex-col gap-3">
      <label class="inline-flex min-h-6 cursor-pointer items-center gap-2 text-sm text-foreground">
        <Checkbox
          :model-value="useLastAiDraftValue"
          @update:model-value="(v) => patchConfig('useLastAiDraft', v === true)"
        />
        <span>Отправить последний ИИ-черновик из этого сценария</span>
      </label>
      <div class="flex flex-col gap-1.5">
        <Label>{{ useLastAiDraftValue ? 'Запасной текст ответа (необязательно)' : 'Текст ответа' }}</Label>
        <Textarea
          :model-value="configStr(step.config, 'text')"
          rows="3"
          placeholder="Будет отправлено клиенту в его канал (Telegram, WhatsApp, MAX)"
          @update:model-value="patchConfig('text', fromInput($event))"
        />
        <p class="text-xs text-muted-foreground">
          {{ useLastAiDraftValue
            ? 'Используется, только если предыдущий шаг не создал ИИ-черновик.'
            : 'Если оставить пустым — отправится последний публичный комментарий записи.' }}
        </p>
      </div>
    </div>

    <!-- if: условие + вложенные шаги then -->
    <div v-else-if="step.type === 'if'" class="flex flex-col gap-3">
      <div class="flex flex-col gap-2">
        <div class="flex flex-wrap items-center gap-4">
          <Label>Условия</Label>
          <span v-if="ifConditions.items.length > 1" class="flex gap-3 text-xs text-muted-foreground">
            <label class="flex cursor-pointer items-center gap-1">
              <input
                type="radio"
                :name="`logic-${step.id}`"
                value="AND"
                class="accent-primary"
                :checked="ifConditions.logic === 'AND'"
                @change="setConditionLogic('AND')"
              />
              <span>все (И)</span>
            </label>
            <label class="flex cursor-pointer items-center gap-1">
              <input
                type="radio"
                :name="`logic-${step.id}`"
                value="OR"
                class="accent-primary"
                :checked="ifConditions.logic === 'OR'"
                @change="setConditionLogic('OR')"
              />
              <span>любое (ИЛИ)</span>
            </label>
          </span>
        </div>

        <div
          v-for="(cond, ci) in ifConditions.items"
          :key="ci"
          class="flex flex-wrap items-center gap-2"
        >
          <Select
            v-if="fields.length"
            :model-value="cond.field || undefined"
            @update:model-value="(v) => patchConditionItem(ci, { field: String(v) })"
          >
            <SelectTrigger
              aria-label="Поле условия"
              class="basis-[38%]"
              :class="hasError && !cond.field.trim() ? 'border-[var(--tone-danger-border)]' : ''"
              :aria-invalid="hasError && !cond.field.trim()"
              :aria-describedby="hasError && !cond.field.trim() ? errorId : undefined"
            >
              <SelectValue placeholder="— поле —" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="status">Статус</SelectItem>
              <SelectItem value="title">Заголовок</SelectItem>
              <SelectItem v-for="f in fields" :key="f.key" :value="`data.${f.key}`">{{ f.name }}</SelectItem>
            </SelectContent>
          </Select>
          <Input
            v-else
            class="basis-[38%]"
            :model-value="cond.field"
            :aria-invalid="hasError && !cond.field.trim()"
            :aria-describedby="hasError && !cond.field.trim() ? errorId : undefined"
            placeholder="поле, напр. status"
            @update:model-value="patchConditionItem(ci, { field: fromInput($event) })"
          />
          <Select :model-value="cond.op" @update:model-value="(v) => patchConditionItem(ci, { op: String(v) })">
            <SelectTrigger aria-label="Оператор условия" class="basis-[24%]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem v-for="o in IF_OPERATORS" :key="o.value" :value="o.value">{{ o.label }}</SelectItem>
            </SelectContent>
          </Select>
          <Input
            v-if="needsValueForOp(cond.op)"
            class="flex-1"
            :model-value="cond.value"
            placeholder="значение"
            @update:model-value="patchConditionItem(ci, { value: fromInput($event) })"
          />
          <span v-else class="flex-1 self-center text-xs text-muted-foreground">— значение не требуется —</span>
          <Button
            v-if="ifConditions.items.length > 1"
            variant="ghost"
            size="sm"
            type="button"
            class="shrink-0 px-2 text-destructive hover:text-destructive"
            title="Убрать условие"
            @click="removeConditionItem(ci)"
          >
            <X class="size-4" />
          </Button>
        </div>

        <Button variant="ghost" size="sm" type="button" class="self-start text-xs" @click="addConditionItem">
          <Plus class="size-3.5" /> добавить условие
        </Button>
      </div>

      <!-- вложенная ветка then -->
      <div class="rounded-lg border border-dashed border-primary/40 bg-primary/5 p-3">
        <div class="mb-2 flex items-center gap-1.5 text-xs font-semibold text-primary">
          <CornerDownRight class="size-3.5" /> Если условие истинно — выполнить:
        </div>
        <div v-if="!thenSteps.length" class="pb-2 text-xs text-muted-foreground">
          Вложенных шагов нет. Добавьте действие ниже.
        </div>
        <div class="flex flex-col gap-3">
          <StepCard
            v-for="(child, ci) in thenSteps"
            :key="child.id"
            :step="child"
            :index="ci"
            :total="thenSteps.length"
            :depth="depth + 1"
            :statuses="statuses"
            :object-types="objectTypes"
            :fields="fields"
            :errors-by-step="errorsByStep"
            @update="updateThenStep(ci, $event)"
            @remove="removeThenStep(ci)"
            @move="moveThenStep(ci, $event)"
          />
        </div>
        <Button variant="outline" size="sm" type="button" class="mt-2" @click="addThenStep">
          <Plus class="size-4" /> вложенный шаг
        </Button>
      </div>
    </div>

    <div
      v-if="hasError"
      :id="errorId"
      role="alert"
      class="mt-3 rounded-md border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-3 py-2 text-xs text-[var(--tone-danger-fg)]"
    >
      <p v-for="err in stepErrors" :key="err">{{ err }}</p>
    </div>
  </div>
</template>
