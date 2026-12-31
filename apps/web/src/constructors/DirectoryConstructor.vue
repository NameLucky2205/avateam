<script setup lang="ts">
import { confirmAction } from '@/lib/action-help';
import { openPromptDialog } from '@/lib/confirm-dialog';
import { computed, onMounted, ref } from 'vue';
import { api, type Directory, type DirectoryValue } from '../api';
import { cn } from '@/lib/utils';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { toast } from '@/components/ui/sonner';
import { Plus, Pencil, Trash2, X } from '@/components/icons';
import { t } from '@/i18n';

const DEFAULT_COLOR = '#7f7f7f';

const directories = ref<Directory[]>([]);
const selectedId = ref<number | null>(null);
const values = ref<DirectoryValue[]>([]);
const valuesLoading = ref(false);
const newDirName = ref('');
const newValue = ref('');
const newColor = ref(DEFAULT_COLOR);
const error = ref('');
const loading = ref(false);
// Счётчики запросов для защиты от гонок при быстром переключении справочников (#558).
let valuesRequestSeq = 0;
let dirsRequestSeq = 0;

function message(e: unknown): string {
  return e instanceof Error ? e.message : t('Непредвиденная ошибка');
}
function fail(e: unknown): void {
  toast.error(message(e));
}

const selectedDir = computed(() => directories.value.find((d) => d.id === selectedId.value) ?? null);

async function loadDirectories(keepSelection = true): Promise<void> {
  const reqSeq = ++dirsRequestSeq;
  const selectionBefore = selectedId.value;
  loading.value = true; error.value = '';
  try {
    const list = await api.directories();
    if (reqSeq !== dirsRequestSeq) return;
    directories.value = list;
    const userSwitched = selectedId.value !== selectionBefore;
    const stillExists = directories.value.some((d) => d.id === selectedId.value);
    if ((!keepSelection && !userSwitched) || !stillExists) {
      const nextId = directories.value[0]?.id ?? null;
      if (selectedId.value !== nextId) values.value = [];
      selectedId.value = nextId;
    }
    if (selectedId.value != null) {
      if (!userSwitched || !stillExists) await loadValues(selectedId.value);
    } else {
      valuesRequestSeq += 1;
      values.value = [];
      valuesLoading.value = false;
    }
  } catch (e) {
    if (reqSeq !== dirsRequestSeq) return;
    error.value = message(e);
  } finally {
    if (reqSeq === dirsRequestSeq) loading.value = false;
  }
}

async function loadValues(dirId: number | null = selectedId.value): Promise<void> {
  const seq = ++valuesRequestSeq;
  if (dirId == null) {
    values.value = [];
    valuesLoading.value = false;
    return;
  }
  valuesLoading.value = true;
  try {
    const detail = await api.directory(dirId);
    if (seq !== valuesRequestSeq || selectedId.value !== dirId) return;
    values.value = detail.values;
  } catch (e) {
    if (seq !== valuesRequestSeq || selectedId.value !== dirId) return;
    values.value = [];
    fail(e);
  } finally {
    if (seq === valuesRequestSeq) valuesLoading.value = false;
  }
}

async function selectDir(id: number): Promise<void> {
  if (selectedId.value !== id) {
    selectedId.value = id;
    values.value = [];
    newValue.value = '';
    newColor.value = DEFAULT_COLOR;
  }
  await loadValues(id);
}

async function createDirectory(): Promise<void> {
  const name = newDirName.value.trim();
  if (!name) return;
  try {
    const d = await api.createDirectory(name);
    newDirName.value = '';
    selectedId.value = d.id;
    values.value = [];
    newValue.value = '';
    newColor.value = DEFAULT_COLOR;
    await loadDirectories(true);
    toast.success(t('Справочник «{v0}» создан', { v0: d.name }));
  } catch (e) { fail(e); }
}

async function renameDirectory(): Promise<void> {
  const dir = selectedDir.value;
  if (!dir) return;
  const dirId = dir.id;
  const prevName = dir.name;
  const raw = await openPromptDialog({
    title: t('Переименовать справочник'),
    message: t('Новое название справочника:'),
    defaultValue: prevName,
    required: true,
    confirmLabel: t('Сохранить'),
  });
  const name = raw?.trim();
  if (!name || name === prevName) return;
  try {
    await api.renameDirectory(dirId, name);
    directories.value = directories.value.map((d) => (d.id === dirId ? { ...d, name } : d));
    await refreshCount();
    toast.success(t('Справочник переименован'));
  } catch (e) { fail(e); }
}

async function deleteDirectory(): Promise<void> {
  const dir = selectedDir.value;
  if (!dir) return;
  const dirId = dir.id;
  const dirName = dir.name;
  if (!(await confirmAction(t('Удалить справочник «{v0}» со всеми значениями?', { v0: dirName }), {'effect': t('Справочник и его значения будут удалены.'), 'scope': t('Выбранный справочник; проверьте поля, которые его используют.'), 'undo': t('Восстановления нет; сохраните нужные значения заранее.')}))) return;
  try {
    await api.deleteDirectory(dirId);
    if (selectedId.value === dirId) {
      valuesRequestSeq += 1;
      selectedId.value = null;
      values.value = [];
      valuesLoading.value = false;
    }
    await loadDirectories(selectedId.value != null);
    toast.success(t('Справочник удалён'));
  } catch (e) { fail(e); }
}

async function addValue(): Promise<void> {
  const dirId = selectedId.value;
  if (dirId == null) return;
  const value = newValue.value.trim();
  if (!value) return;
  const color = newColor.value || null;
  const seq = valuesRequestSeq;
  try {
    const v = await api.addDirValue(dirId, value, color);
    if (selectedId.value === dirId && seq === valuesRequestSeq) {
      if (!values.value.some((x) => x.id === v.id)) {
        values.value = [...values.value, v];
      }
      newValue.value = '';
      newColor.value = DEFAULT_COLOR;
    } else if (selectedId.value === dirId) {
      await loadValues(dirId);
    }
    await refreshCount();
  } catch (e) { fail(e); }
}

async function saveValueText(v: DirectoryValue): Promise<void> {
  const dirId = selectedId.value;
  const seq = valuesRequestSeq;
  const text = v.value.trim();
  if (!text || text === v.value) { v.value = text || v.value; }
  if (!text) return;
  try {
    await api.updateDirValue(v.id, { value: text });
  } catch (e) {
    fail(e);
    if (selectedId.value === dirId && seq === valuesRequestSeq) await loadValues(dirId);
  }
}

async function saveValueColor(v: DirectoryValue, color: string): Promise<void> {
  const dirId = selectedId.value;
  const seq = valuesRequestSeq;
  try {
    const updated = await api.updateDirValue(v.id, { color });
    if (selectedId.value === dirId && seq === valuesRequestSeq) v.color = updated.color;
  } catch (e) {
    fail(e);
    if (selectedId.value === dirId && seq === valuesRequestSeq) await loadValues(dirId);
  }
}

async function deleteValue(v: DirectoryValue): Promise<void> {
  const dirId = selectedId.value;
  const seq = valuesRequestSeq;
  const ok = await confirmAction(
    t('Удалить значение «{v0}»?', { v0: v.value }),
    {
      effect: t('Значение исчезнет из выпадающих списков этого справочника.'),
      scope: t('Выбранное значение справочника; сохранённые в записях значения могут потерять привязку.'),
      undo: t('Значение можно добавить заново, но прежний идентификатор не восстановится.'),
    },
    { destructive: true, confirmLabel: t('Удалить') },
  );
  if (!ok) return;
  try {
    await api.deleteDirValue(v.id);
    if (selectedId.value === dirId && seq === valuesRequestSeq) {
      values.value = values.value.filter((x) => x.id !== v.id);
    } else if (selectedId.value === dirId) {
      await loadValues(dirId);
    }
    await refreshCount();
  } catch (e) { fail(e); }
}

/** Подтянуть актуальные valueCount в левый список без перевыбора. */
async function refreshCount(): Promise<void> {
  const reqSeq = ++dirsRequestSeq;
  try {
    const list = await api.directories();
    if (reqSeq !== dirsRequestSeq) return;
    directories.value = list;
  } catch { /* счётчик не критичен */ }
}

function dirRowClass(isActive: boolean): string {
  return cn(
    'flex items-center gap-2 rounded-lg px-3 py-2 cursor-pointer transition-colors',
    isActive ? 'bg-primary/10 ring-1 ring-primary/30' : 'hover:bg-muted',
  );
}

onMounted(() => loadDirectories(false));
</script>

<template>
  <Banner v-if="error" tone="danger">{{ error }}</Banner>

  <div v-else class="grid items-start gap-4 md:grid-cols-[300px_1fr]">
    <!-- список справочников -->
    <Card>
      <CardHeader class="flex flex-row items-center justify-between gap-2 space-y-0">
        <CardTitle class="text-base">{{ t('Справочники') }}</CardTitle>
        <Badge variant="secondary">{{ directories.length }}</Badge>
      </CardHeader>
      <CardContent class="flex flex-col gap-3">
        <ul class="flex flex-col gap-1">
          <li
            v-for="d in directories" :key="d.id"
            :class="dirRowClass(d.id === selectedId)"
            role="button"
            tabindex="0"
            @keydown.enter.self.prevent="selectDir(d.id)"
            @keydown.space.self.prevent="selectDir(d.id)"
            :aria-pressed="d.id === selectedId"
            @click="selectDir(d.id)"
          >
            <span class="flex-1 truncate text-sm" :class="d.id === selectedId ? 'font-medium text-foreground' : 'text-foreground'">{{ d.name }}</span>
            <span class="min-w-5 text-right text-xs text-muted-foreground">{{ d.valueCount }}</span>
          </li>
          <li v-if="!directories.length && !loading" class="px-3 py-6 text-center text-sm text-muted-foreground"> {{ t('Справочников пока нет') }} </li>
        </ul>

        <div class="flex gap-2 border-t pt-3">
          <Input v-model="newDirName" :aria-label="t('Название нового справочника')" :placeholder="t('Новый справочник')" class="h-9" @keyup.enter="createDirectory" />
          <Button size="default" class="shrink-0" :disabled="!newDirName.trim()" @click="createDirectory">
            <Plus class="size-4" /> {{ t('Создать') }} </Button>
        </div>
      </CardContent>
    </Card>

    <!-- значения выбранного справочника -->
    <Card>
      <template v-if="selectedDir">
        <CardHeader class="flex flex-row items-center justify-between gap-2 space-y-0">
          <CardTitle class="truncate text-base">{{ selectedDir.name }}</CardTitle>
          <div class="flex shrink-0 items-center gap-2">
            <Button variant="outline" size="sm" @click="renameDirectory">
              <Pencil class="size-4" /> {{ t('Переименовать') }} </Button>
            <Button variant="destructive" size="sm" @click="deleteDirectory">
              <Trash2 class="size-4" /> {{ t('Удалить') }} </Button>
          </div>
        </CardHeader>
        <CardContent class="flex flex-col gap-4">
          <!-- добавление значения -->
          <div class="flex items-center gap-2">
            <input
              type="color"
              :value="newColor || '#7f7f7f'"
              class="size-9 shrink-0 cursor-pointer rounded-md border bg-transparent p-0.5"
              @input="newColor = ($event.target as HTMLInputElement).value"
            />
            <Input v-model="newValue" :aria-label="t('Новое значение справочника')" :placeholder="t('Новое значение')" class="h-9 flex-1" @keyup.enter="addValue" />
            <Button size="default" class="shrink-0" :disabled="!newValue.trim()" @click="addValue">
              <Plus class="size-4" /> {{ t('Значение') }} </Button>
          </div>

          <!-- список значений -->
          <ul class="flex flex-col divide-y">
            <li v-for="v in values" :key="v.id" class="flex items-center gap-2 py-2.5">
              <input
                type="color"
                :value="v.color || '#7f7f7f'"
                class="size-7 shrink-0 cursor-pointer rounded-full border bg-transparent p-0.5"
                @change="saveValueColor(v, ($event.target as HTMLInputElement).value)"
              />
              <Input
                v-model="v.value"
                class="h-9 flex-1"
                @blur="saveValueText(v)"
                @keyup.enter="saveValueText(v)"
              />
              <Button variant="ghost" size="sm" class="shrink-0 text-muted-foreground hover:text-destructive" @click="deleteValue(v)">
                <X class="size-4" /> {{ t('Удалить') }} </Button>
            </li>
            <li v-if="valuesLoading && !values.length" class="py-8 text-center text-sm text-muted-foreground" role="status"> {{ t('Загрузка…') }} </li>
            <li v-else-if="!values.length" class="py-8 text-center text-sm text-muted-foreground"> {{ t('В справочнике пока нет значений') }} </li>
          </ul>
        </CardContent>
      </template>
      <CardContent v-else class="py-16 text-center text-sm text-muted-foreground"> {{ t('Выберите справочник слева или создайте новый') }} </CardContent>
    </Card>
  </div>
</template>
