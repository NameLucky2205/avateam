<script setup lang="ts">
import { confirmAction } from '@/lib/action-help';
import { toast } from '@/components/ui/sonner';
import { computed, reactive, ref, watch } from 'vue';
import { req } from '../http';
import { api, type Directory, type FieldStats } from '../api';
import { Progress } from '@/components/ui/progress';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Table, TableBody, TableCell, TableEmpty, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Plus, Pencil, Trash2, X, BarChart3, ChevronDown } from '@/components/icons';
import { defaultCurrency, t as tr } from '@/i18n';

// --- props ---
const props = defineProps<{ objectTypeKey: string }>();

// --- типы ответов API (read-эндпоинты уже существуют) ---
interface FieldTypeDef {
  key: string;
  name: string;
  group: string;
  json: string;
  options?: string[];
}
interface FieldRow {
  id: number;
  key: string;
  name: string;
  type: string;
  options: Record<string, unknown> | null;
  set_name: string;
  position: number;
}
interface ObjectTypeDetail {
  id: number;
  key: string;
  name: string;
  base: string;
  status_set_id: number | null;
  fields: FieldRow[];
  statuses: unknown[];
}

// --- состояние ---
const meta = ref<ObjectTypeDetail | null>(null);
const catalog = ref<FieldTypeDef[]>([]);
const directories = ref<Directory[]>([]);
const loading = ref(false);
const error = ref('');

// --- утилита запроса ---

function message(e: unknown): string {
  return e instanceof Error ? e.message : tr('Непредвиденная ошибка');
}

async function load(): Promise<void> {
  loading.value = true;
  error.value = '';
  try {
    const [ot, types, dirs] = await Promise.all([
      // ?retired=1 — с выведенными из употребления полями: конструктор — единственное место, где они видны.
      req<ObjectTypeDetail>(`/api/object-types/${encodeURIComponent(props.objectTypeKey)}?retired=1`),
      req<FieldTypeDef[]>('/api/field-types'),
      api.directories()
    ]);
    meta.value = ot;
    catalog.value = types;
    directories.value = dirs;
  } catch (e) {
    error.value = message(e);
  } finally {
    loading.value = false;
  }
}
watch(() => props.objectTypeKey, load, { immediate: true });

// --- справочник типов: быстрый доступ ---
const typeByKey = computed<Record<string, FieldTypeDef>>(() => {
  const map: Record<string, FieldTypeDef> = {};
  for (const t of catalog.value) map[t.key] = t;
  return map;
});
function typeName(key: string): string {
  return typeByKey.value[key]?.name ?? key;
}
function typeSupports(typeKey: string, option: string): boolean {
  return Boolean(typeByKey.value[typeKey]?.options?.includes(option));
}

// directoryId, заданный у поля (list/multilist «из справочника»), иначе null
function fieldDirectoryId(f: FieldRow): number | null {
  const raw = (f.options ?? {})['directoryId'];
  const id = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN;
  return Number.isInteger(id) && id > 0 ? id : null;
}
function directoryName(id: number): string {
  return directories.value.find((d) => d.id === id)?.name ?? `#${id}`;
}

// читаемое описание опций в таблице
function optionsSummary(f: FieldRow): string {
  const o = f.options ?? {};
  const parts: string[] = [];
  const dirId = fieldDirectoryId(f);
  if (dirId == null) {
    const values = o['values'];
    if (Array.isArray(values) && values.length) parts.push(values.join(', '));
  }
  if (f.type === 'calc' && typeof o['formula'] === 'string' && o['formula'].trim()) {
    parts.push(tr('формула: {v0}', { v0: o['formula'].trim() }));
  }
  if (typeof o['currency'] === 'string' && o['currency']) parts.push(tr('валюта: {v0}', { v0: o['currency'] }));
  if (o['required'] === true) parts.push(tr('обязательное'));
  if (o['noDup'] === true) parts.push(tr('запрет дублей'));
  // Выведено из употребления (0212): поле заменил расчёт, нигде, кроме конструктора, его не видно.
  if (o['retired'] === true) parts.push(tr('выведено: заменено расчётом, нигде не показывается'));
  else if (o['hidden'] === true) parts.push(tr('скрыто в карточке'));
  return parts.length ? parts.join(' · ') : '—';
}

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

// --- модалка создания ---
type ValueSource = 'manual' | 'directory';
interface FieldForm {
  name: string;
  key: string;
  keyTouched: boolean;
  type: string;
  valueSource: ValueSource;
  directoryId: number | null;
  values: string[];
  currency: string;
  formula: string;
  output: string;
  required: boolean;
  noDup: boolean;
  /** Скрыть пустое поле в карточке и форме создания (служебное, дубль — жучок №113). */
  hidden: boolean;
}
function emptyForm(): FieldForm {
  return {
    name: '',
    key: '',
    keyTouched: false,
    type: 'string',
    valueSource: 'manual',
    directoryId: null,
    values: [],
    currency: defaultCurrency(),
    formula: '',
    output: 'number',
    required: false,
    noDup: false,
    hidden: false
  };
}
const showCreate = ref(false);
const form = reactive<FieldForm>(emptyForm());
const saving = ref(false);
const editingId = ref<number | null>(null);
const isEdit = computed(() => editingId.value != null);
/**
 * Опции редактируемого поля, которых форма не показывает: границы числа
 * (min/max/integer), подсказка, знаки после запятой. Сервер заменяет options
 * целиком, и переименование «Суммы сделки» молча снимало запрет на минус
 * (жучок №119). Форма правит только свои ключи, остальное возвращает как было.
 */
const keptOptions = ref<Record<string, unknown>>({});
const FORM_OPTION_KEYS = ['values', 'directoryId', 'currency', 'formula', 'output', 'required', 'noDup', 'hidden'];

const CALC_OUTPUT_OPTIONS = computed(() => [
  { value: 'number', label: tr('Число') },
  { value: 'money', label: tr('Деньги') },
  { value: 'percentage', label: tr('Процент') },
  { value: 'text', label: tr('Текст') },
  { value: 'date', label: tr('Дата') },
]);

function openCreate(): void {
  Object.assign(form, emptyForm());
  if (catalog.value[0]) form.type = catalog.value[0].key;
  editingId.value = null;
  keptOptions.value = {};
  showCreate.value = true;
}
// Редактирование существующего поля: имя и опции меняем, ключ и тип — нет
// (значения записей хранятся в data по ключу и привязаны к типу).
function openEdit(f: FieldRow): void {
  const o = (f.options ?? {}) as Record<string, unknown>;
  keptOptions.value = Object.fromEntries(Object.entries(o).filter(([key]) => !FORM_OPTION_KEYS.includes(key)));
  const dirId = fieldDirectoryId(f);
  Object.assign(form, {
    name: f.name,
    key: f.key,
    keyTouched: true,
    type: f.type,
    valueSource: dirId != null ? 'directory' : 'manual',
    directoryId: dirId,
    values: dirId == null && Array.isArray(o['values']) ? (o['values'] as unknown[]).map(String) : [],
    currency: typeof o['currency'] === 'string' && o['currency'].trim() ? o['currency'].trim().toUpperCase() : defaultCurrency(),
    formula: typeof o['formula'] === 'string' ? o['formula'] : '',
    output: typeof o['output'] === 'string' && o['output'] ? o['output'] : 'number',
    required: o['required'] === true,
    noDup: o['noDup'] === true,
    hidden: o['hidden'] === true,
  } satisfies FieldForm);
  editingId.value = f.id;
  showCreate.value = true;
}
function closeCreate(): void {
  showCreate.value = false;
  editingId.value = null;
}

watch(
  () => form.name,
  (name) => {
    if (!form.keyTouched) form.key = slugify(name);
  }
);

const isListType = computed(() => form.type === 'list' || form.type === 'multilist');
// Денежная валюта по умолчанию: простой 'money' и составной 'currency'.
const isMoneyType = computed(() => form.type === 'money' || form.type === 'currency');
const isCalcType = computed(() => form.type === 'calc');
const supportsRequired = computed(() => typeSupports(form.type, 'required'));
const supportsNoDup = computed(() => typeSupports(form.type, 'noDup'));
const fromDirectory = computed(() => isListType.value && form.valueSource === 'directory');

function setValueSource(source: ValueSource): void {
  form.valueSource = source;
  // При переключении на «вручную» убираем привязку к справочнику; при переключении
  // на «из справочника» очищаем ручные значения, чтобы не сохранять их зря.
  if (source === 'manual') form.directoryId = null;
  else form.values = [];
}

function addValue(): void {
  form.values = [...form.values, ''];
}
function setValue(index: number, value: string): void {
  form.values = form.values.map((v, i) => (i === index ? value : v));
}
function removeValue(index: number): void {
  form.values = form.values.filter((_, i) => i !== index);
}

function buildOptions(): Record<string, unknown> {
  const opts: Record<string, unknown> = { ...keptOptions.value };
  if (isListType.value) {
    if (fromDirectory.value && form.directoryId != null) {
      // Источник — справочник: значения резолвит бэкенд по directoryId,
      // ручные values не сохраняем.
      opts['directoryId'] = form.directoryId;
    } else {
      opts['values'] = form.values.map((v) => v.trim()).filter((v) => v.length > 0);
    }
  }
  if (isMoneyType.value && form.currency.trim()) {
    opts['currency'] = form.currency.trim().toUpperCase();
  }
  if (isCalcType.value) {
    opts['formula'] = form.formula.trim();
    if (form.output.trim()) opts['output'] = form.output.trim();
  }
  if (supportsRequired.value && form.required) opts['required'] = true;
  if (supportsNoDup.value && form.noDup) opts['noDup'] = true;
  if (form.hidden) opts['hidden'] = true;
  return opts;
}

const canSave = computed(() => {
  if (form.name.trim().length === 0 || form.key.trim().length === 0) return false;
  // «Из справочника» требует выбранного справочника.
  if (fromDirectory.value && form.directoryId == null) return false;
  if (isCalcType.value && form.formula.trim().length === 0) return false;
  return true;
});

interface FieldMutationResponse {
  recalculation?: { processed: number; updated: number; pending: boolean };
}

async function submitCreate(): Promise<void> {
  if (!canSave.value || saving.value) return;
  saving.value = true;
  try {
    let response: FieldMutationResponse | undefined;
    if (editingId.value != null) {
      // Правка: меняем только имя и опции (ключ/тип неизменны).
      response = await req<FieldMutationResponse>(`/api/fields/${editingId.value}`, {
        method: 'PATCH',
        body: JSON.stringify({ name: form.name.trim(), options: buildOptions() })
      });
    } else {
      response = await req<FieldMutationResponse>(`/api/object-types/${encodeURIComponent(props.objectTypeKey)}/fields`, {
        method: 'POST',
        body: JSON.stringify({
          key: form.key.trim(),
          name: form.name.trim(),
          type: form.type,
          options: buildOptions()
        })
      });
    }
    if (response?.recalculation) {
      if (response.recalculation.pending) {
        toast.success(tr('Формула сохранена. Пересчитано записей: {v0}, остальные обновляются в фоне', { v0: response.recalculation.processed }));
      } else if (response.recalculation.processed > 0) {
        toast.success(tr('Формула сохранена. Пересчитано записей: {v0}', { v0: response.recalculation.processed }));
      } else {
        toast.success(tr('Вычисляемое поле сохранено'));
      }
    }
    closeCreate();
    await load();
  } catch (e) {
    toast.error(message(e));
  } finally {
    saving.value = false;
  }
}

// --- удаление (DELETE) ---
async function removeField(f: FieldRow): Promise<void> {
  if (!(await confirmAction(tr('Удалить поле «{v0}»?', { v0: f.name }), {'effect': tr('Поле исчезнет из настройки типа и его форм.'), 'scope': tr('Поле выбранного типа записей; проверьте использующие его отчёты и правила.'), 'undo': tr('Сохраните настройки заранее; автоматической отмены нет.')}))) return;
  try {
    await req<unknown>(`/api/fields/${f.id}`, { method: 'DELETE' });
    await load();
  } catch (e) {
    toast.error(message(e));
  }
}

const fields = computed<FieldRow[]>(() => meta.value?.fields ?? []);

// --- статистика заполнения полей (owner/admin) ---
// Сворачиваемый блок: на каждое поле — бар percent% и «filled/total».
const showStats = ref(false);
const stats = ref<FieldStats | null>(null);
const statsLoading = ref(false);
const statsError = ref('');

async function loadStats(): Promise<void> {
  statsLoading.value = true;
  statsError.value = '';
  try {
    stats.value = await api.fieldStats(props.objectTypeKey);
  } catch (e) {
    statsError.value = message(e);
  } finally {
    statsLoading.value = false;
  }
}

function toggleStats(): void {
  showStats.value = !showStats.value;
  // Грузим лениво при первом раскрытии; при смене типа кэш сбрасывается ниже.
  if (showStats.value && stats.value == null && !statsLoading.value) void loadStats();
}

// При смене типа объекта сбрасываем статистику (она привязана к типу).
watch(() => props.objectTypeKey, () => {
  stats.value = null;
  statsError.value = '';
  showStats.value = false;
});
</script>

<template>
  <div class="mb-4 flex items-center gap-3">
    <h3 class="text-lg font-semibold text-foreground">{{ tr('Поля') }}</h3>
    <Badge variant="secondary">{{ fields.length }}</Badge>
    <div class="flex-1"></div>
    <Button variant="outline" size="sm" :class="{ 'bg-accent': showStats }" @click="toggleStats">
      <BarChart3 class="size-4" /> {{ tr('Статистика заполнения') }} <ChevronDown class="size-4 transition-transform" :class="{ 'rotate-180': showStats }" />
    </Button>
    <Button size="sm" @click="openCreate"><Plus class="size-4" /> {{ tr('Поле') }}</Button>
  </div>

  <!-- сворачиваемый блок «Статистика заполнения полей» -->
  <div v-if="showStats" class="mb-4 rounded-card border bg-card p-4 shadow-card">
    <div class="mb-3 flex items-center gap-2">
      <h4 class="text-sm font-semibold text-foreground">{{ tr('Заполненность полей') }}</h4>
      <Badge v-if="stats" variant="secondary" class="tabular-nums">{{ stats.total }} {{ tr('записей') }}</Badge>
      <span v-if="statsLoading" class="text-xs text-muted-foreground">{{ tr('загрузка…') }}</span>
    </div>
    <div
      v-if="statsError"
      class="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
    >
      {{ statsError }}
    </div>
    <p v-else-if="stats && !stats.fields.length && !statsLoading" class="text-sm text-muted-foreground"> {{ tr('Нет полей для анализа.') }} </p>
    <p v-else-if="stats && stats.total === 0 && !statsLoading" class="text-sm text-muted-foreground"> {{ tr('У этого типа пока нет записей.') }} </p>
    <div v-else-if="stats" class="flex flex-col gap-2.5">
      <div v-for="fs in stats.fields" :key="fs.key" class="flex flex-col gap-1">
        <div class="flex items-center gap-2 text-sm">
          <span class="truncate font-medium text-foreground">{{ fs.name }}</span>
          <span class="ml-auto shrink-0 tabular-nums text-muted-foreground">
            {{ fs.filled }}/{{ fs.total }} · {{ fs.percent }}%
          </span>
        </div>
        <Progress :model-value="Math.max(0, Math.min(100, fs.percent))" class="h-1.5" />
      </div>
    </div>
  </div>

  <div
    v-if="error"
    class="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
  >
    {{ error }}
  </div>

  <div v-else class="rounded-card border bg-card shadow-card">
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{{ tr('Название') }}</TableHead>
          <TableHead>{{ tr('Ключ') }}</TableHead>
          <TableHead>{{ tr('Тип') }}</TableHead>
          <TableHead>{{ tr('Опции') }}</TableHead>
          <TableHead class="w-28 text-right"></TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <TableRow v-for="f in fields" :key="f.id">
          <TableCell class="font-medium text-foreground">{{ f.name }}</TableCell>
          <TableCell>
            <code class="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground">{{ f.key }}</code>
          </TableCell>
          <TableCell><Badge variant="secondary">{{ typeName(f.type) }}</Badge></TableCell>
          <TableCell class="text-muted-foreground">
            <Badge v-if="fieldDirectoryId(f) != null" variant="outline" class="mr-1"> {{ tr('справочник:') }} {{ directoryName(fieldDirectoryId(f)!) }}
            </Badge>
            <span>{{ optionsSummary(f) }}</span>
          </TableCell>
          <TableCell class="text-right whitespace-nowrap">
            <Button variant="ghost" size="sm" :aria-label="tr('Изменить')" @click="openEdit(f)">
              <Pencil class="size-4" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              class="text-destructive hover:text-destructive"
              :aria-label="tr('Удалить')"
              @click="removeField(f)"
            >
              <Trash2 class="size-4" />
            </Button>
          </TableCell>
        </TableRow>
        <TableEmpty v-if="!fields.length && !loading" :colspan="5">{{ tr('Полей пока нет') }}</TableEmpty>
      </TableBody>
    </Table>
  </div>

  <!-- модалка создания поля -->
  <Dialog v-model:open="showCreate">
    <DialogContent>
      <DialogHeader><DialogTitle>{{ isEdit ? tr('Изменить поле') : tr('Новое поле') }}</DialogTitle></DialogHeader>
      <div class="flex flex-col gap-3">
        <div class="flex flex-col gap-1.5">
          <Label>{{ tr('Название') }}</Label>
          <Input v-model="form.name" :placeholder="tr('Например, Сумма сделки')" />
        </div>

        <div class="flex flex-col gap-1.5">
          <Label>{{ tr('Ключ') }}</Label>
          <Input v-model="form.key" placeholder="auto" :disabled="isEdit" @input="form.keyTouched = true" />
        </div>

        <div class="flex flex-col gap-1.5">
          <Label>{{ tr('Тип') }}</Label>
          <Select :model-value="form.type" :disabled="isEdit" @update:model-value="form.type = String($event)">
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem v-for="t in catalog" :key="t.key" :value="t.key">{{ t.name }}</SelectItem>
            </SelectContent>
          </Select>
          <p v-if="isEdit" class="text-xs text-muted-foreground">{{ tr('Ключ и тип нельзя изменить после создания — меняются имя и опции.') }}</p>
        </div>

        <!-- источник значений для списков -->
        <div v-if="isListType" class="flex flex-col gap-1.5">
          <Label>{{ tr('Источник значений') }}</Label>
          <div class="flex gap-2">
            <Button
              type="button"
              size="sm"
              :variant="form.valueSource === 'manual' ? 'default' : 'outline'"
              @click="setValueSource('manual')"
            > {{ tr('Список вручную') }} </Button>
            <Button
              type="button"
              size="sm"
              :variant="form.valueSource === 'directory' ? 'default' : 'outline'"
              @click="setValueSource('directory')"
            > {{ tr('Из справочника') }} </Button>
          </div>
        </div>

        <!-- значения для списков: ручной редактор -->
        <div v-if="isListType && form.valueSource === 'manual'" class="flex flex-col gap-1.5">
          <Label>{{ tr('Значения') }}</Label>
          <div class="flex flex-col gap-2">
            <div v-for="(v, i) in form.values" :key="i" class="flex gap-2">
              <Input
                :model-value="v"
                :placeholder="tr('значение')"
                @update:model-value="setValue(i, String($event))"
              />
              <Button
                variant="ghost"
                size="sm"
                type="button"
                class="text-destructive hover:text-destructive"
                :aria-label="tr('Удалить значение')"
                @click="removeValue(i)"
              >
                <X class="size-4" />
              </Button>
            </div>
            <Button variant="outline" size="sm" type="button" class="self-start" @click="addValue">
              <Plus class="size-4" /> {{ tr('значение') }} </Button>
          </div>
        </div>

        <!-- значения для списков: выбор справочника -->
        <div v-if="isListType && form.valueSource === 'directory'" class="flex flex-col gap-1.5">
          <Label>{{ tr('Справочник') }}</Label>
          <Select
            :model-value="form.directoryId != null ? String(form.directoryId) : ''"
            @update:model-value="form.directoryId = $event ? Number($event) : null"
          >
            <SelectTrigger><SelectValue :placeholder="tr('Выберите справочник')" /></SelectTrigger>
            <SelectContent>
              <SelectItem v-for="d in directories" :key="d.id" :value="String(d.id)">
                {{ d.name }} ({{ d.valueCount }})
              </SelectItem>
            </SelectContent>
          </Select>
          <p v-if="!directories.length" class="text-xs text-muted-foreground"> {{ tr('Справочников пока нет — создайте их в разделе «Справочники».') }} </p>
        </div>

        <!-- валюта для денег -->
        <div v-if="isMoneyType" class="flex flex-col gap-1.5">
          <Label>{{ tr('Валюта') }}</Label>
          <Input v-model="form.currency" :placeholder="defaultCurrency()" />
        </div>

        <!-- формула и тип результата для вычисляемого поля (#575) -->
        <template v-if="isCalcType">
          <div class="flex flex-col gap-1.5">
            <Label for="fc-formula">{{ tr('Формула') }}</Label>
            <Input id="fc-formula" v-model="form.formula" placeholder="price * qty" />
            <p class="text-xs text-muted-foreground">
              {{ tr('После сохранения существующие записи этого типа будут автоматически пересчитаны.') }}
            </p>
          </div>
          <div class="flex flex-col gap-1.5">
            <Label>{{ tr('Тип результата') }}</Label>
            <Select :model-value="form.output" @update:model-value="form.output = String($event)">
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem v-for="opt in CALC_OUTPUT_OPTIONS" :key="opt.value" :value="opt.value">
                  {{ opt.label }}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>
        </template>

        <!-- чекбоксы опций -->
        <label v-if="supportsRequired" class="flex items-center gap-2 text-sm">
          <input type="checkbox" v-model="form.required" class="size-4 accent-primary" />
          <span class="text-foreground">{{ tr('Обязательное') }}</span>
        </label>
        <label v-if="supportsNoDup" class="flex items-center gap-2 text-sm">
          <input type="checkbox" v-model="form.noDup" class="size-4 accent-primary" />
          <span class="text-foreground">{{ tr('Запрет дублей') }}</span>
        </label>
        <!-- Служебное поле или дубль: значения хранятся, но пустое поле не
             мешает в карточке и форме создания (жучок №113). -->
        <label class="flex items-start gap-2 text-sm">
          <input type="checkbox" v-model="form.hidden" class="mt-0.5 size-4 accent-primary" />
          <span>
            <span class="text-foreground">{{ tr('Скрыть в карточке') }}</span>
            <span class="block text-xs text-muted-foreground">{{ tr('Пустое поле не показывается в карточке и форме создания. Заполненное остаётся на виду; значения не удаляются, снять отметку можно в любой момент.') }}</span>
          </span>
        </label>
      </div>
      <DialogFooter>
        <Button variant="outline" @click="closeCreate">{{ tr('Отмена') }}</Button>
        <Button :disabled="!canSave || saving" @click="submitCreate">
          {{ saving ? tr('Сохранение…') : tr('Сохранить') }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
