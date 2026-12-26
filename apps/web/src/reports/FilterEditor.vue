<script setup lang="ts">
import { computed } from 'vue';
import type { FieldRow, ReportFilter, ReportFilterItem, ReportFilterLogic, ReportFilterOp } from '../api';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Filter, Plus, X } from '@/components/icons';
import { t } from '@/i18n';

// Конструктор фильтра отчёта (Filter DSL). Работает с config.filter иммутабельно
// через v-model: любое изменение порождает новый объект ReportFilter | undefined.
const props = defineProps<{
  modelValue: ReportFilter | undefined;
  fields: FieldRow[]; // поля текущего типа объекта (для опций data.<key>)
}>();
const emit = defineEmits<{ (e: 'update:modelValue', v: ReportFilter | undefined): void }>();

// ---- whitelist top-level полей с человекочитаемыми подписями ----
interface FieldOption {
  value: string;
  label: string;
  numeric: boolean; // влияет на приведение значения к Number
}
const TOP_LEVEL_FIELDS: FieldOption[] = [
  { value: 'title', label: t('Название'), numeric: false },
  { value: 'status', label: t('Статус (ключ)'), numeric: false },
  { value: 'statusKey', label: t('Статус (statusKey)'), numeric: false },
  { value: 'teamId', label: t('Команда'), numeric: true },
  { value: 'authorId', label: t('Автор'), numeric: true },
  { value: 'projectId', label: t('Проект'), numeric: true },
  { value: 'counterpartyId', label: t('Контрагент'), numeric: true },
  { value: 'parentId', label: t('Родитель'), numeric: true },
  { value: 'createdAt', label: t('Создано'), numeric: false },
  { value: 'updatedAt', label: t('Обновлено'), numeric: false },
  { value: 'startAt', label: t('Старт'), numeric: false },
  { value: 'dueAt', label: t('Срок'), numeric: false },
  { value: 'id', label: 'ID', numeric: true },
];

// ---- операторы с русскими подписями ----
interface OpOption {
  value: ReportFilterOp;
  label: string;
  arity: 'one' | 'two' | 'list' | 'none'; // форма ввода значения
}
const OPERATORS: OpOption[] = [
  { value: 'eq', label: '=', arity: 'one' },
  { value: 'ne', label: '≠', arity: 'one' },
  { value: 'gt', label: '>', arity: 'one' },
  { value: 'gte', label: '≥', arity: 'one' },
  { value: 'lt', label: '<', arity: 'one' },
  { value: 'lte', label: '≤', arity: 'one' },
  { value: 'contains', label: t('содержит'), arity: 'one' },
  { value: 'startswith', label: t('начинается с'), arity: 'one' },
  { value: 'in', label: t('в списке'), arity: 'list' },
  { value: 'between', label: t('между'), arity: 'two' },
  { value: 'is_null', label: t('пусто'), arity: 'none' },
  { value: 'not_null', label: t('не пусто'), arity: 'none' },
];
// числовые операторы — для них значение приводим к Number даже у текстовых полей
const NUMERIC_OPS = new Set<ReportFilterOp>(['gt', 'gte', 'lt', 'lte']);
const NUMERIC_FIELD_TYPES = new Set(['number', 'money']);

// поля типа объекта как опции data.<key>
const dataFieldOptions = computed<FieldOption[]>(() =>
  props.fields.map((f) => ({
    value: `data.${f.key}`,
    label: t('{v0} (поле)', { v0: f.name }),
    numeric: NUMERIC_FIELD_TYPES.has(f.type),
  })),
);
const allFieldOptions = computed<FieldOption[]>(() => [...TOP_LEVEL_FIELDS, ...dataFieldOptions.value]);

function fieldOption(field: string): FieldOption | undefined {
  return allFieldOptions.value.find((o) => o.value === field);
}
function opOption(op: ReportFilterOp): OpOption {
  return OPERATORS.find((o) => o.value === op) ?? OPERATORS[0]!;
}

const items = computed<ReportFilterItem[]>(() => props.modelValue?.items ?? []);

/**
 * Условие без значения отчётом не применяется (см. dropIncompleteConditions на
 * сервере). Помечаем такие строки, иначе непонятно, почему цифра не меняется.
 */
function isIncomplete(item: ReportFilterItem): boolean {
  if (opOption(item.op).arity === 'none') return false;
  const v = item.value as unknown;
  if (v == null) return true;
  if (typeof v === 'string') return v.trim() === '';
  if (Array.isArray(v)) return v.length === 0;
  return false;
}
const logic = computed<ReportFilterLogic>(() => props.modelValue?.logic ?? 'AND');

// ---- иммутабельная эмиссия: пустой список → undefined ----
function emitFilter(nextLogic: ReportFilterLogic, nextItems: ReportFilterItem[]): void {
  if (nextItems.length === 0) {
    emit('update:modelValue', undefined);
    return;
  }
  emit('update:modelValue', { logic: nextLogic, items: nextItems });
}

function setLogic(l: ReportFilterLogic): void {
  emitFilter(l, items.value);
}

function addItem(): void {
  const next: ReportFilterItem = { field: 'title', op: 'eq', value: '' };
  emitFilter(logic.value, [...items.value, next]);
}

function removeItem(index: number): void {
  emitFilter(logic.value, items.value.filter((_, i) => i !== index));
}

function patchItem(index: number, patch: Partial<ReportFilterItem>): void {
  const next = items.value.map((it, i) => (i === index ? { ...it, ...patch } : it));
  emitFilter(logic.value, next);
}

// ---- смена поля: сбрасываем значение под текущую арность ----
function onFieldChange(index: number, field: string): void {
  patchItem(index, { field, value: defaultValueForArity(opOption(items.value[index]!.op).arity) });
}

// ---- смена оператора: подгоняем форму значения под новую арность ----
function onOpChange(index: number, op: ReportFilterOp): void {
  const arity = opOption(op).arity;
  patchItem(index, { op, value: defaultValueForArity(arity) });
}

function defaultValueForArity(arity: OpOption['arity']): unknown {
  if (arity === 'none') return undefined;
  if (arity === 'two') return ['', ''];
  return '';
}

// нужно ли числовое приведение для значения условия
function isNumericItem(it: ReportFilterItem): boolean {
  return NUMERIC_OPS.has(it.op) || (fieldOption(it.field)?.numeric ?? false);
}
function coerce(raw: string, numeric: boolean): string | number {
  if (!numeric) return raw;
  const n = Number(raw);
  return raw.trim() !== '' && Number.isFinite(n) ? n : raw;
}

// ---- обработчики ввода значений ----
function setSingle(index: number, raw: string): void {
  const it = items.value[index]!;
  patchItem(index, { value: coerce(raw, isNumericItem(it)) });
}
function setBetween(index: number, pos: 0 | 1, raw: string): void {
  const it = items.value[index]!;
  const numeric = isNumericItem(it);
  const cur = Array.isArray(it.value) ? [...(it.value as unknown[])] : ['', ''];
  cur[pos] = coerce(raw, numeric);
  patchItem(index, { value: [cur[0] ?? '', cur[1] ?? ''] });
}
function setList(index: number, raw: string): void {
  const it = items.value[index]!;
  const numeric = isNumericItem(it);
  const list = raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
    .map((s) => coerce(s, numeric));
  patchItem(index, { value: list });
}

// ---- отображение текущих значений в инпутах ----
function singleValue(it: ReportFilterItem): string {
  return it.value == null ? '' : String(it.value);
}
function betweenValue(it: ReportFilterItem, pos: 0 | 1): string {
  const v = Array.isArray(it.value) ? (it.value as unknown[])[pos] : '';
  return v == null ? '' : String(v);
}
function listValue(it: ReportFilterItem): string {
  return Array.isArray(it.value) ? (it.value as unknown[]).map((v) => String(v)).join(', ') : '';
}
function arityOf(it: ReportFilterItem): OpOption['arity'] {
  return opOption(it.op).arity;
}
</script>

<template>
  <div class="space-y-2">
    <div class="flex items-center gap-2">
      <Label class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        <Filter class="mr-1 inline size-3.5 align-[-2px]" />{{ t('Фильтр') }} </Label>
      <span v-if="items.length" class="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
        {{ items.length }}
      </span>
      <div class="flex-1"></div>
      <!-- переключатель логики AND/OR (segmented) -->
      <div v-if="items.length > 1" class="inline-flex gap-0.5 rounded-lg border border-border bg-surface-subtle p-0.5">
        <Button
          v-for="l in (['AND', 'OR'] as const)"
          :key="l"
          type="button"
          variant="ghost"
          size="xs"
          :selected="logic === l"
          :aria-pressed="logic === l"
          class="h-6 px-2 text-[11px] font-semibold"
          @click="setLogic(l)"
        >
          {{ l === 'AND' ? t('И') : t('ИЛИ') }}
        </Button>
      </div>
    </div>

    <!-- список условий -->
    <div
      v-for="(it, i) in items"
      :key="i"
      class="space-y-1.5 rounded-lg border bg-background p-2"
      :class="isIncomplete(it) ? 'border-dashed border-status-warning-border' : 'border-border'"
    >
      <!-- Незаполненное условие отчётом не применяется — говорим об этом,
           иначе цифра «не меняется» без объяснений. -->
      <p v-if="isIncomplete(it)" class="text-[10px] text-status-warning-fg"> {{ t('Условие не заполнено — в отчёте не учитывается') }} </p>
      <div class="flex items-start gap-1.5">
        <div class="min-w-0 flex-1 space-y-1.5">
          <!-- поле -->
          <Select
            :model-value="it.field"
            @update:model-value="(v) => onFieldChange(i, String(v))"
          >
            <SelectTrigger class="h-8 w-full text-xs"><SelectValue :placeholder="t('Поле…')" /></SelectTrigger>
            <SelectContent>
              <SelectItem v-for="o in TOP_LEVEL_FIELDS" :key="o.value" :value="o.value">{{ o.label }}</SelectItem>
              <SelectItem v-for="o in dataFieldOptions" :key="o.value" :value="o.value">{{ o.label }}</SelectItem>
            </SelectContent>
          </Select>

          <div class="flex items-center gap-1.5">
            <!-- оператор -->
            <Select
              :model-value="it.op"
              @update:model-value="(v) => onOpChange(i, v as ReportFilterOp)"
            >
              <SelectTrigger class="h-8 w-28 shrink-0 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem v-for="o in OPERATORS" :key="o.value" :value="o.value">{{ o.label }}</SelectItem>
              </SelectContent>
            </Select>

            <!-- значение: один инпут -->
            <Input
              v-if="arityOf(it) === 'one'"
              class="h-8 min-w-0 flex-1 text-xs"
              :model-value="singleValue(it)"
              :placeholder="t('значение')"
              @update:model-value="(v) => setSingle(i, String(v))"
            />
            <!-- значение: список через запятую -->
            <Input
              v-else-if="arityOf(it) === 'list'"
              class="h-8 min-w-0 flex-1 text-xs"
              :model-value="listValue(it)"
              placeholder="a, b, c"
              @update:model-value="(v) => setList(i, String(v))"
            />
            <!-- значение: between (два инпута) -->
            <template v-else-if="arityOf(it) === 'two'">
              <Input
                class="h-8 min-w-0 flex-1 text-xs"
                :model-value="betweenValue(it, 0)"
                :placeholder="t('от')"
                @update:model-value="(v) => setBetween(i, 0, String(v))"
              />
              <span class="shrink-0 text-xs text-muted-foreground">—</span>
              <Input
                class="h-8 min-w-0 flex-1 text-xs"
                :model-value="betweenValue(it, 1)"
                :placeholder="t('до')"
                @update:model-value="(v) => setBetween(i, 1, String(v))"
              />
            </template>
            <!-- none: без значения -->
            <span v-else class="flex-1 text-[11px] italic text-muted-foreground">{{ t('без значения') }}</span>
          </div>
        </div>

        <Button
          variant="ghost"
          size="sm"
          class="h-8 shrink-0 px-1.5 text-muted-foreground hover:text-destructive"
          :title="t('Удалить условие')"
          @click="removeItem(i)"
        >
          <X class="size-4" />
        </Button>
      </div>
    </div>

    <Button variant="outline" size="sm" class="w-full text-xs" @click="addItem">
      <Plus class="size-3.5" /> {{ t('Условие') }} </Button>
  </div>
</template>
