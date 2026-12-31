<script setup lang="ts">
import { confirmAction } from '@/lib/action-help';
// Per-record редактор строк «Меток данных» (Data Tags).
// Загружает строки записи (entries) + сводки (summaries) и каталог доступных меток.
// Доступная метка: isActive И (appliesTo пуст ИЛИ содержит objectTypeKey).
// Поддерживает добавление / редактирование / удаление строк через api.dataTags.*.
import { computed, ref, watch } from 'vue';
import {
  api,
  type DataTag,
  type DataTagField,
  type DataTagEntry,
} from '../api';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import {
  Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { toast } from '@/components/ui/sonner';
import { Plus, Pencil, Trash2, Tags } from '@/components/icons';
import { isCompositeType, formatComposite, formatCalc } from './composite-fields';
import {
  toDataTagDateInput,
  toDataTagDateTimeInput,
  normalizeDataTagDateTimeValue,
  formatDataTagDateValue,
} from '../constructors/data-tags/data-tag-helpers';
import { t as tr, intlLocale } from '@/i18n';

const props = withDefaults(
  defineProps<{ recordId: number; objectTypeKey: string; mayEdit?: boolean }>(),
  { mayEdit: undefined },
);

// ── состояние загрузки ──
const entries = ref<DataTagEntry[]>([]);
const summaries = ref<Record<string, Record<string, number>>>({});
const allTags = ref<DataTag[]>([]);
const loading = ref(false);
const error = ref('');
const serverCanEdit = ref<boolean | null>(null);

/** Может ли пользователь изменять строки меток на этой записи (#504). */
const canEdit = computed<boolean>(() => {
  if (props.mayEdit === false) return false;
  if (serverCanEdit.value !== null) return serverCanEdit.value;
  return !loading.value;
});

/** Доступные метки для текущего типа объекта. */
const availableTags = computed<DataTag[]>(() =>
  allTags.value.filter(
    (t) => t.isActive && (t.appliesTo.length === 0 || t.appliesTo.includes(props.objectTypeKey)),
  ),
);

const tagById = computed<Map<number, DataTag>>(() => {
  const m = new Map<number, DataTag>();
  for (const t of allTags.value) m.set(t.id, t);
  return m;
});

/** Строки, сгруппированные по метке (только метки с хотя бы одной строкой). */
interface TagGroup {
  tag: DataTag;
  rows: DataTagEntry[];
}
const groups = computed<TagGroup[]>(() => {
  const order: number[] = [];
  const byTag = new Map<number, DataTagEntry[]>();
  for (const e of entries.value) {
    if (!byTag.has(e.dataTagId)) {
      byTag.set(e.dataTagId, []);
      order.push(e.dataTagId);
    }
    byTag.get(e.dataTagId)!.push(e);
  }
  return order
    .map((id) => {
      const tag = tagById.value.get(id);
      return tag ? { tag, rows: byTag.get(id)! } : null;
    })
    .filter((g): g is TagGroup => g != null);
});

let loadSeq = 0;

async function load(recordId: number): Promise<void> {
  const seq = ++loadSeq;
  loading.value = true;
  error.value = '';
  try {
    const [rec, tags] = await Promise.all([
      api.dataTags.forRecord(recordId),
      api.dataTags.list(),
    ]);
    if (seq !== loadSeq || recordId !== props.recordId) return;
    entries.value = rec.entries;
    summaries.value = rec.summaries;
    const recWithRights = rec as typeof rec & { canEdit?: boolean };
    serverCanEdit.value = typeof recWithRights.canEdit === 'boolean' ? recWithRights.canEdit : null;
    allTags.value = tags;
  } catch (e) {
    if (seq !== loadSeq || recordId !== props.recordId) return;
    error.value = e instanceof Error ? e.message : tr('Не удалось загрузить метки данных');
    entries.value = [];
    summaries.value = {};
    serverCanEdit.value = false;
  } finally {
    if (seq === loadSeq && recordId === props.recordId) loading.value = false;
  }
}

// ── форматирование значения подполя для read-only показа ──
function formatFieldValue(field: DataTagField, value: unknown): string {
  if (isCompositeType(field.type)) {
    const s = formatComposite(field.type, value);
    return s || '—';
  }
  if (field.type === 'calc') {
    const output = typeof field.options?.output === 'string' ? field.options.output : undefined;
    return formatCalc(value, output);
  }
  if (value == null || value === '') return '—';
  if (typeof value === 'boolean') return value ? tr('Да') : tr('Нет');
  if (Array.isArray(value)) return value.map((v) => String(v)).join(', ') || '—';
  if (field.type === 'date' || field.type === 'datetime') {
    return formatDataTagDateValue(field.type, value, intlLocale());
  }
  return String(value);
}

/** Сводки метки по её ключу: [{ key, value }]. */
function tagSummaries(tag: DataTag): { key: string; value: number }[] {
  const byKey = summaries.value[tag.key];
  if (!byKey) return [];
  return Object.entries(byKey).map(([key, value]) => ({ key, value }));
}

// ── форма добавления / редактирования строки ──
const dialogOpen = ref(false);
const saving = ref(false);
const formError = ref('');
// Выбранная метка для формы (id как строка для Select).
const selectedTagId = ref<number | null>(null);
// Редактируемая строка (null = создание новой).
const editingEntry = ref<DataTagEntry | null>(null);
// Значения подполей формы (key → значение). Иммутабельно обновляются.
const formValues = ref<Record<string, unknown>>({});

const selectedTag = computed<DataTag | null>(() =>
  selectedTagId.value != null ? tagById.value.get(selectedTagId.value) ?? null : null,
);

watch(() => props.recordId, (id) => {
  dialogOpen.value = false;
  editingEntry.value = null;
  selectedTagId.value = null;
  formValues.value = {};
  formError.value = '';
  saving.value = false;
  error.value = '';
  serverCanEdit.value = null;
  void load(id);
}, { immediate: true });

/** Редактируемые (не calc) подполя выбранной метки. */
const editableFields = computed<DataTagField[]>(() =>
  (selectedTag.value?.fields ?? []).filter((f) => f.type !== 'calc'),
);

/** Calc-подполя — read-only, показываем при редактировании существующей строки. */
const calcFields = computed<DataTagField[]>(() =>
  (selectedTag.value?.fields ?? []).filter((f) => f.type === 'calc'),
);

const dialogTitle = computed(() => (editingEntry.value ? tr('Изменить строку') : tr('Новая строка')));

function fieldLabel(f: DataTagField): string {
  return f.label?.trim() || f.key;
}

function openAdd(): void {
  if (!canEdit.value) return;
  editingEntry.value = null;
  selectedTagId.value = availableTags.value.length === 1 ? availableTags.value[0]!.id : null;
  formValues.value = {};
  formError.value = '';
  dialogOpen.value = true;
}

function openEdit(entry: DataTagEntry): void {
  if (!canEdit.value) return;
  editingEntry.value = entry;
  selectedTagId.value = entry.dataTagId;
  formValues.value = { ...entry.values };
  formError.value = '';
  dialogOpen.value = true;
}

function onSelectTag(v: unknown): void {
  const id = typeof v === 'string' ? Number(v) : null;
  selectedTagId.value = id != null && Number.isFinite(id) ? id : null;
  // При смене метки сбрасываем введённые значения.
  formValues.value = {};
}

// ── чтение/запись значения подполя в форме (иммутабельно) ──
function fieldStringValue(f: DataTagField): string {
  const v = formValues.value[f.key];
  if (v == null) return '';
  return typeof v === 'number' ? String(v) : String(v);
}

function setFieldValue(key: string, value: unknown): void {
  formValues.value = { ...formValues.value, [key]: value };
}

function onTextInput(f: DataTagField, e: Event): void {
  setFieldValue(f.key, (e.target as HTMLInputElement).value);
}

function onNumberInput(f: DataTagField, e: Event): void {
  const raw = (e.target as HTMLInputElement).value.trim();
  setFieldValue(f.key, raw === '' ? undefined : Number(raw));
}

function onDateInput(f: DataTagField, e: Event): void {
  const raw = (e.target as HTMLInputElement).value.trim();
  setFieldValue(f.key, raw === '' ? undefined : raw);
}

function onDateTimeInput(f: DataTagField, e: Event): void {
  const raw = (e.target as HTMLInputElement).value.trim();
  setFieldValue(f.key, raw === '' ? undefined : raw);
}

function onCheckbox(f: DataTagField, v: boolean | 'indeterminate'): void {
  setFieldValue(f.key, v === true);
}

function onSelectField(f: DataTagField, v: unknown): void {
  setFieldValue(f.key, typeof v === 'string' ? v : undefined);
}

/** Варианты для list-подполя из options.values. */
function fieldOptionsList(f: DataTagField): string[] {
  const raw = f.options?.values;
  if (!Array.isArray(raw)) return [];
  return raw.filter((v): v is string => typeof v === 'string');
}

/** Проверка required на клиенте: пустое обязательное → ключ поля. */
function firstMissingRequired(): DataTagField | null {
  for (const f of editableFields.value) {
    if (!f.required) continue;
    const v = formValues.value[f.key];
    const empty = v == null || (typeof v === 'string' && v.trim() === '');
    if (empty) return f;
  }
  return null;
}

async function submit(): Promise<void> {
  if (!canEdit.value) return;
  formError.value = '';
  const tag = selectedTag.value;
  if (!tag) { formError.value = tr('Выберите метку'); return; }

  const missing = firstMissingRequired();
  if (missing) {
    formError.value = tr('Заполните обязательное поле «{v0}»', { v0: fieldLabel(missing) });
    return;
  }

  const targetId = props.recordId;
  const editTarget = editingEntry.value;
  const payload: Record<string, unknown> = { ...formValues.value };
  for (const f of editableFields.value) {
    if (f.type !== 'datetime') continue;
    const raw = payload[f.key];
    if (raw == null || raw === '') continue;
    const normalized = normalizeDataTagDateTimeValue(raw);
    if (normalized === null) {
      formError.value = tr('Укажите корректные дату и время для поля «{v0}»', { v0: fieldLabel(f) });
      return;
    }
    payload[f.key] = normalized;
  }
  saving.value = true;
  try {
    if (editTarget) {
      await api.dataTags.updateEntry(targetId, editTarget.id, payload);
      if (targetId !== props.recordId) return;
      toast.success(tr('Строка обновлена'));
    } else {
      await api.dataTags.addEntry(targetId, tag.id, payload);
      if (targetId !== props.recordId) return;
      toast.success(tr('Строка добавлена'));
    }
    dialogOpen.value = false;
    await load(targetId);
  } catch (e) {
    if (targetId === props.recordId) {
      formError.value = e instanceof Error ? e.message : tr('Не удалось сохранить строку');
    }
  } finally {
    if (targetId === props.recordId) saving.value = false;
  }
}

async function removeEntry(entry: DataTagEntry): Promise<void> {
  if (!canEdit.value) return;
  const targetId = props.recordId;
  const tag = tagById.value.get(entry.dataTagId);
  const confirmed = await confirmAction(tr('Удалить строку метки «{v0}»?', { v0: tag?.name ?? '' }), {
    effect: tr('Строка данных метки будет удалена.'), scope: tr('Только выбранная строка этой записи.'),
    undo: tr('Восстановления нет; сохраните нужные значения заранее.'),
  }, { destructive: true, confirmLabel: tr('Удалить') });
  if (!confirmed || targetId !== props.recordId) return;
  try {
    await api.dataTags.deleteEntry(targetId, entry.id);
    if (targetId !== props.recordId) return;
    toast.success(tr('Строка удалена'));
    await load(targetId);
  } catch (e) {
    if (targetId === props.recordId) {
      toast.error(e instanceof Error ? e.message : tr('Не удалось удалить строку'));
    }
  }
}
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col gap-4">
    <!-- шапка с кнопкой добавления -->
    <div class="flex items-center justify-between">
      <span class="flex items-center gap-1.5 text-sm font-medium">
        <Tags class="size-4 text-muted-foreground" /> {{ tr('Метки данных') }} </span>
      <Button
        v-if="canEdit"
        type="button"
        variant="default"
        size="sm"
        :disabled="loading || !availableTags.length"
        @click="openAdd"
      >
        <Plus class="size-4" /> {{ tr('Добавить') }} </Button>
    </div>

    <!-- загрузка -->
    <div v-if="loading" class="flex flex-col gap-2">
      <div
        v-for="n in 2" :key="n"
        class="space-y-2 rounded-lg border border-border px-3 py-2.5"
      >
        <div class="h-3.5 w-1/3 animate-pulse rounded bg-skeleton"></div>
        <div class="h-3 w-2/3 animate-pulse rounded bg-skeleton"></div>
      </div>
    </div>

    <!-- ошибка -->
    <Banner v-else-if="error" tone="danger">
      {{ error }}
    </Banner>

    <!-- пусто -->
    <div v-else-if="!groups.length" class="grid place-items-center px-6 py-12 text-center">
      <div class="max-w-xs">
        <span class="mx-auto mb-3 grid size-14 place-items-center rounded-2xl bg-muted text-muted-foreground">
          <Tags class="size-7" />
        </span>
        <p class="text-sm font-medium text-foreground">{{ tr('Меток данных нет') }}</p>
        <p class="mt-1 text-xs text-muted-foreground">
          <template v-if="!canEdit"> {{ tr('Только просмотр.') }} </template>
          <template v-else-if="availableTags.length"> {{ tr('Нажмите «Добавить», чтобы внести первую строку данных.') }} </template>
          <template v-else> {{ tr('Для этого типа объекта нет применимых меток.') }} </template>
        </p>
      </div>
    </div>

    <!-- группы по метке -->
    <div v-else class="flex flex-col gap-5">
      <section v-for="g in groups" :key="g.tag.id" class="flex flex-col gap-2">
        <!-- заголовок метки -->
        <div class="flex items-center gap-2">
          <span
            class="inline-block size-2.5 shrink-0 rounded-full"
            :style="{ background: g.tag.color || '#94a3b8' }"
          ></span>
          <h4 class="text-sm font-semibold text-foreground">{{ g.tag.name }}</h4>
          <Badge variant="secondary" class="font-normal tabular-nums">{{ g.rows.length }}</Badge>
        </div>

        <!-- строки -->
        <div class="flex flex-col gap-2">
          <div
            v-for="row in g.rows" :key="row.id"
            class="group flex items-start gap-3 rounded-card border border-border bg-card px-3 py-2.5"
          >
            <div class="min-w-0 flex-1">
              <dl class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
                <template v-for="f in g.tag.fields" :key="f.key">
                  <dt class="text-muted-foreground">{{ fieldLabel(f) }}</dt>
                  <dd class="min-w-0 break-words text-foreground">
                    {{ formatFieldValue(f, row.values[f.key]) }}
                  </dd>
                </template>
              </dl>
            </div>
            <ButtonGroup v-if="canEdit" :attached="false" :aria-label="tr('Действия со строкой')" class="shrink-0 gap-1">
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                class="text-muted-foreground hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5"
                :aria-label="tr('Редактировать строку')"
                @click="openEdit(row)"
              >
                <Pencil class="size-3.5" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                class="text-muted-foreground hover:bg-[var(--v5b-destructive-soft-bg)] hover:text-[var(--v5b-destructive-soft-fg)] [&_svg:not(.v5b-glass-icon)]:size-3.5"
                :aria-label="tr('Удалить строку')"
                @click="removeEntry(row)"
              >
                <Trash2 class="size-3.5" />
              </Button>
            </ButtonGroup>
          </div>
        </div>

        <!-- сводки метки -->
        <div
          v-if="tagSummaries(g.tag).length"
          class="flex flex-wrap gap-x-4 gap-y-1 rounded-md bg-muted/40 px-3 py-2 text-xs"
        >
          <div
            v-for="sm in tagSummaries(g.tag)" :key="sm.key"
            class="flex items-center gap-1.5"
          >
            <span class="text-muted-foreground">{{ sm.key }}:</span>
            <span class="font-medium tabular-nums text-foreground">
              {{ new Intl.NumberFormat(intlLocale(), { maximumFractionDigits: 2 }).format(sm.value) }}
            </span>
          </div>
        </div>
      </section>
    </div>

    <!-- диалог добавления / редактирования -->
    <Dialog v-model:open="dialogOpen">
      <DialogContent class="max-w-lg">
        <DialogHeader><DialogTitle>{{ dialogTitle }}</DialogTitle></DialogHeader>
        <div class="flex max-h-[60vh] flex-col gap-3 overflow-y-auto">
          <!-- выбор метки (только при создании) -->
          <div v-if="!editingEntry" class="flex flex-col gap-1.5">
            <Label>{{ tr('Метка') }}</Label>
            <Select
              :model-value="selectedTagId != null ? String(selectedTagId) : ''"
              @update:model-value="onSelectTag"
            >
              <SelectTrigger><SelectValue :placeholder="tr('Выберите метку')" /></SelectTrigger>
              <SelectContent>
                <SelectItem v-for="t in availableTags" :key="t.id" :value="String(t.id)">
                  {{ t.name }}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>

          <!-- подполя метки -->
          <template v-if="selectedTag">
            <div
              v-for="f in editableFields" :key="f.key"
              class="flex flex-col gap-1.5"
            >
              <Label>
                {{ fieldLabel(f) }}
                <span v-if="f.required" class="text-destructive">*</span>
              </Label>

              <!-- checkbox -->
              <div v-if="f.type === 'checkbox'" class="pt-0.5">
                <Checkbox
                  :model-value="formValues[f.key] === true"
                  @update:model-value="onCheckbox(f, $event)"
                />
              </div>

              <!-- list -->
              <Select
                v-else-if="f.type === 'list'"
                :model-value="(formValues[f.key] as string | undefined) ?? undefined"
                @update:model-value="onSelectField(f, $event)"
              >
                <SelectTrigger><SelectValue placeholder="—" /></SelectTrigger>
                <SelectContent>
                  <SelectItem v-for="v in fieldOptionsList(f)" :key="v" :value="v">{{ v }}</SelectItem>
                </SelectContent>
              </Select>

              <!-- date -->
              <input
                v-else-if="f.type === 'date'"
                type="date"
                class="h-9 rounded-md border border-input bg-transparent px-2 text-sm shadow-sm focus:outline-none focus:ring-2 focus:ring-ring"
                :value="toDataTagDateInput(formValues[f.key])"
                @input="onDateInput(f, $event)"
                @change="onDateInput(f, $event)"
              />

              <!-- datetime (#741) -->
              <input
                v-else-if="f.type === 'datetime'"
                type="datetime-local"
                class="h-9 rounded-md border border-input bg-transparent px-2 text-sm shadow-sm focus:outline-none focus:ring-2 focus:ring-ring"
                :value="toDataTagDateTimeInput(formValues[f.key])"
                @input="onDateTimeInput(f, $event)"
                @change="onDateTimeInput(f, $event)"
              />

              <!-- number / money -->
              <Input
                v-else-if="f.type === 'number' || f.type === 'money'"
                type="number"
                :model-value="fieldStringValue(f)"
                @input="onNumberInput(f, $event)"
              />

              <!-- остальное (string/text/прочее) -->
              <Input
                v-else
                :model-value="fieldStringValue(f)"
                @input="onTextInput(f, $event)"
              />
            </div>

            <!-- calc-подполя (read-only, только при редактировании) -->
            <div
              v-for="f in calcFields" :key="f.key"
              class="flex flex-col gap-1.5"
            >
              <Label>{{ fieldLabel(f) }}</Label>
              <div class="flex h-9 items-center rounded-md border border-dashed border-input bg-muted/30 px-2 text-sm text-muted-foreground">
                <span v-if="editingEntry">{{ formatFieldValue(f, editingEntry.values[f.key]) }}</span>
                <span v-else>{{ tr('вычисляется автоматически') }}</span>
              </div>
            </div>
          </template>

          <p v-if="formError" class="text-sm text-destructive">{{ formError }}</p>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" size="default" @click="dialogOpen = false">{{ tr('Отмена') }}</Button>
          <Button type="button" variant="default" size="default" :disabled="!selectedTag || saving" @click="submit">
            {{ saving ? tr('Сохранение…') : tr('Сохранить') }}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </div>
</template>
