<script setup lang="ts">
import { confirmAction } from '@/lib/action-help';
import { computed, onMounted, ref, watch } from 'vue';
import {
  api,
  type DataTag,
  type DataTagField,
  type DataTagInput,
  type DataTagSummaryConfig,
  type ObjectTypeLite,
} from '../api';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { toast } from '@/components/ui/sonner';
import { Plus, Trash2, Tags } from '@/components/icons';
import DataTagFieldsEditor from './data-tags/DataTagFieldsEditor.vue';
import DataTagSummaryEditor from './data-tags/DataTagSummaryEditor.vue';
import { message } from './data-tags/data-tag-helpers';
import { t as tr } from '@/i18n';

const DEFAULT_COLOR = '#7f7f7f';

const tags = ref<DataTag[]>([]);
const objectTypes = ref<ObjectTypeLite[]>([]);
const selectedId = ref<number | null>(null);
const newTagName = ref('');
const error = ref('');
const loading = ref(false);

function fail(e: unknown): void {
  toast.error(message(e));
}

const selected = computed<DataTag | null>(() => tags.value.find((t) => t.id === selectedId.value) ?? null);

async function load(keepSelection = true): Promise<void> {
  loading.value = true; error.value = '';
  try {
    const [list, types] = await Promise.all([api.dataTags.list(), api.objectTypes()]);
    tags.value = list;
    objectTypes.value = types;
    const stillExists = list.some((t) => t.id === selectedId.value);
    if (!keepSelection || !stillExists) {
      selectedId.value = list[0]?.id ?? null;
    }
  } catch (e) {
    error.value = message(e);
  } finally {
    loading.value = false;
  }
}
onMounted(() => load(false));

function selectTag(id: number): void {
  selectedId.value = id;
}

/** Заменить метку в списке новой версией (иммутабельно). */
function replaceTag(updated: DataTag): void {
  tags.value = tags.value.map((t) => (t.id === updated.id ? updated : t));
}

async function createTag(): Promise<void> {
  const name = newTagName.value.trim();
  if (!name) return;
  try {
    const created = await api.dataTags.create({ name });
    newTagName.value = '';
    tags.value = [...tags.value, created];
    selectedId.value = created.id;
    toast.success(tr('Метка «{v0}» создана', { v0: created.name }));
  } catch (e) { fail(e); }
}

/** Сохранить патч у выбранной метки и обновить список. */
async function patchSelected(patch: Partial<DataTagInput> & { isActive?: boolean }): Promise<void> {
  const current = selected.value;
  if (!current) return;
  try {
    const updated = await api.dataTags.update(current.id, patch);
    replaceTag(updated);
  } catch (e) { fail(e); await load(); }
}

async function saveName(): Promise<void> {
  const current = selected.value;
  if (!current) return;
  const name = nameDraft.value.trim();
  if (!name || name === current.name) { nameDraft.value = current.name; return; }
  await patchSelected({ name });
  toast.success(tr('Метка переименована'));
}

async function saveColor(color: string): Promise<void> {
  await patchSelected({ color });
}

async function saveIcon(): Promise<void> {
  const current = selected.value;
  if (!current) return;
  const icon = iconDraft.value.trim();
  if (icon === (current.icon ?? '')) return;
  await patchSelected({ icon });
}

async function toggleActive(value: boolean): Promise<void> {
  await patchSelected({ isActive: value });
}

function toggleAppliesTo(key: string, checked: boolean): void {
  const current = selected.value;
  if (!current) return;
  const next = checked
    ? [...current.appliesTo, key]
    : current.appliesTo.filter((k) => k !== key);
  void patchSelected({ appliesTo: next });
}

async function saveFields(fields: DataTagField[]): Promise<void> {
  await patchSelected({ fields });
}

async function saveSummary(summaryConfig: DataTagSummaryConfig): Promise<void> {
  await patchSelected({ summaryConfig });
}

async function deleteTag(): Promise<void> {
  const current = selected.value;
  if (!current) return;
  if (!(await confirmAction(tr('Удалить метку «{v0}» со всем конфигом?', { v0: current.name }), {'effect': tr('Метка и её настройки будут удалены.'), 'scope': tr('Выбранная метка данных.'), 'undo': tr('Автоматической отмены нет; сохраните нужные настройки и данные заранее.')}))) return;
  try {
    await api.dataTags.remove(current.id);
    tags.value = tags.value.filter((t) => t.id !== current.id);
    selectedId.value = tags.value[0]?.id ?? null;
    toast.success(tr('Метка удалена'));
  } catch (e) { fail(e); }
}

// Черновики простых полей — синхронизируются при смене выбранной метки.
const nameDraft = ref('');
const iconDraft = ref('');
function syncDrafts(tag: DataTag | null): void {
  nameDraft.value = tag?.name ?? '';
  iconDraft.value = tag?.icon ?? '';
}
// Реакция на смену выбранной метки — пересинхронизируем черновики.
const selectedKey = computed(() => selected.value?.id ?? null);
watch(selectedKey, () => syncDrafts(selected.value), { immediate: true });

function rowClass(isActive: boolean): string {
  return cn(
    'flex items-center gap-2 rounded-lg px-3 py-2 cursor-pointer transition-colors',
    isActive ? 'bg-primary/10 ring-1 ring-primary/30' : 'hover:bg-muted',
  );
}

function appliesToSummary(tag: DataTag): string {
  if (!tag.appliesTo.length) return tr('все типы');
  return tr('{v0} тип(ов)', { v0: tag.appliesTo.length });
}
</script>

<template>
  <div v-if="error" class="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">{{ error }}</div>

  <div v-else class="grid items-start gap-4 md:grid-cols-[300px_1fr]">
    <!-- список меток -->
    <Card>
      <CardHeader class="flex flex-row items-center justify-between gap-2 space-y-0">
        <CardTitle class="flex items-center gap-2 text-base">
          <Tags class="size-4 text-primary" /> {{ tr('Метки данных') }} </CardTitle>
        <Badge variant="secondary">{{ tags.length }}</Badge>
      </CardHeader>
      <CardContent class="flex flex-col gap-3">
        <ul class="flex flex-col gap-1">
          <li
            v-for="t in tags" :key="t.id"
            :class="rowClass(t.id === selectedId)"
            role="button"
            tabindex="0"
            @keydown.enter.self.prevent="selectTag(t.id)"
            @keydown.space.self.prevent="selectTag(t.id)"
            :aria-pressed="t.id === selectedId"
            @click="selectTag(t.id)"
          >
            <span
              class="size-3 shrink-0 rounded-full border"
              :style="{ backgroundColor: t.color || DEFAULT_COLOR }"
            ></span>
            <span class="flex-1 truncate text-sm" :class="t.isActive ? 'text-foreground' : 'text-muted-foreground line-through'">
              {{ t.name }}
            </span>
            <span class="min-w-5 text-right text-xs text-muted-foreground">{{ t.fields.length }}</span>
          </li>
          <li v-if="!tags.length && !loading" class="px-3 py-6 text-center text-sm text-muted-foreground"> {{ tr('Меток пока нет') }} </li>
        </ul>

        <div class="flex gap-2 border-t pt-3">
          <Input v-model="newTagName" :placeholder="tr('Новая метка')" class="h-9" @keyup.enter="createTag" />
          <Button size="sm" class="shrink-0" :disabled="!newTagName.trim()" @click="createTag">
            <Plus class="size-4" /> {{ tr('Метка') }} </Button>
        </div>
      </CardContent>
    </Card>

    <!-- редактор выбранной метки -->
    <Card>
      <template v-if="selected">
        <CardHeader class="flex flex-row items-center justify-between gap-2 space-y-0">
          <CardTitle class="truncate text-base">{{ tr('Настройка метки') }}</CardTitle>
          <Button variant="destructive" size="sm" class="shrink-0" @click="deleteTag">
            <Trash2 class="size-4" /> {{ tr('Удалить') }} </Button>
        </CardHeader>
        <CardContent class="flex flex-col gap-6">
          <!-- основные свойства -->
          <div class="grid gap-4 sm:grid-cols-[1fr_auto_auto_auto] sm:items-end">
            <div class="flex flex-col gap-1.5">
              <Label>{{ tr('Название') }}</Label>
              <Input v-model="nameDraft" class="h-9" @blur="saveName" @keyup.enter="saveName" />
            </div>
            <div class="flex flex-col gap-1.5">
              <Label>{{ tr('Цвет') }}</Label>
              <input
                type="color"
                :value="selected.color || DEFAULT_COLOR"
                class="h-9 w-12 cursor-pointer rounded-md border bg-transparent p-0.5"
                @change="saveColor(($event.target as HTMLInputElement).value)"
              />
            </div>
            <div class="flex flex-col gap-1.5">
              <Label>{{ tr('Иконка') }}</Label>
              <Input v-model="iconDraft" :placeholder="tr('напр. tag')" class="h-9 w-28" @blur="saveIcon" @keyup.enter="saveIcon" />
            </div>
            <label class="flex h-9 items-center gap-2 text-sm">
              <Checkbox :model-value="selected.isActive" @update:model-value="toggleActive(Boolean($event))" />
              <span class="text-foreground">{{ tr('Активна') }}</span>
            </label>
          </div>

          <!-- применимость к типам -->
          <div class="flex flex-col gap-2">
            <div class="flex items-center gap-2">
              <Label>{{ tr('Применимо к типам') }}</Label>
              <Badge variant="outline">{{ appliesToSummary(selected) }}</Badge>
            </div>
            <p class="text-xs text-muted-foreground">{{ tr('Если ничего не выбрано — метка доступна для всех типов объектов.') }}</p>
            <div class="flex flex-wrap gap-x-4 gap-y-2">
              <label v-for="ot in objectTypes" :key="ot.key" class="flex items-center gap-2 text-sm">
                <Checkbox
                  :model-value="selected.appliesTo.includes(ot.key)"
                  @update:model-value="toggleAppliesTo(ot.key, Boolean($event))"
                />
                <span class="text-foreground">{{ ot.name }}</span>
              </label>
              <span v-if="!objectTypes.length" class="text-sm text-muted-foreground">{{ tr('Типов объектов нет') }}</span>
            </div>
          </div>

          <!-- подполя -->
          <div class="border-t pt-5">
            <DataTagFieldsEditor :fields="selected.fields" @commit="saveFields" />
          </div>

          <!-- сводки -->
          <div class="border-t pt-5">
            <DataTagSummaryEditor
              :summary-config="selected.summaryConfig"
              :fields="selected.fields"
              @commit="saveSummary"
            />
          </div>
        </CardContent>
      </template>
      <CardContent v-else class="py-16 text-center text-sm text-muted-foreground"> {{ tr('Выберите метку слева или создайте новую') }} </CardContent>
    </Card>
  </div>
</template>
