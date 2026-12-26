<script setup lang="ts">
import { confirmAction } from '@/lib/action-help';
import { openPromptDialog } from '@/lib/confirm-dialog';
import { computed, onMounted, ref } from 'vue';
import { api, type Directory, type DirectoryValue } from '../api';
import { cn } from '@/lib/utils';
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
const newDirName = ref('');
const newValue = ref('');
const newColor = ref(DEFAULT_COLOR);
const error = ref('');
const loading = ref(false);

function message(e: unknown): string {
  return e instanceof Error ? e.message : t('Непредвиденная ошибка');
}
function fail(e: unknown): void {
  toast.error(message(e));
}

const selectedDir = computed(() => directories.value.find((d) => d.id === selectedId.value) ?? null);

async function loadDirectories(keepSelection = true): Promise<void> {
  loading.value = true; error.value = '';
  try {
    directories.value = await api.directories();
    const stillExists = directories.value.some((d) => d.id === selectedId.value);
    if (!keepSelection || !stillExists) {
      selectedId.value = directories.value[0]?.id ?? null;
    }
    if (selectedId.value != null) await loadValues();
    else values.value = [];
  } catch (e) {
    error.value = message(e);
  } finally {
    loading.value = false;
  }
}

async function loadValues(): Promise<void> {
  if (selectedId.value == null) { values.value = []; return; }
  try {
    const detail = await api.directory(selectedId.value);
    values.value = detail.values;
  } catch (e) {
    values.value = [];
    fail(e);
  }
}

async function selectDir(id: number): Promise<void> {
  selectedId.value = id;
  await loadValues();
}

async function createDirectory(): Promise<void> {
  const name = newDirName.value.trim();
  if (!name) return;
  try {
    const d = await api.createDirectory(name);
    newDirName.value = '';
    await loadDirectories(false);
    await selectDir(d.id);
    toast.success(t('Справочник «{v0}» создан', { v0: d.name }));
  } catch (e) { fail(e); }
}

async function renameDirectory(): Promise<void> {
  if (!selectedDir.value) return;
  const raw = await openPromptDialog({
    title: t('Переименовать справочник'),
    message: t('Новое название справочника:'),
    defaultValue: selectedDir.value.name,
    required: true,
    confirmLabel: t('Сохранить'),
  });
  const name = raw?.trim();
  if (!name || name === selectedDir.value.name) return;
  try {
    await api.renameDirectory(selectedDir.value.id, name);
    await loadDirectories();
    toast.success(t('Справочник переименован'));
  } catch (e) { fail(e); }
}

async function deleteDirectory(): Promise<void> {
  if (!selectedDir.value) return;
  if (!(await confirmAction(t('Удалить справочник «{v0}» со всеми значениями?', { v0: selectedDir.value.name }), {'effect': t('Справочник и его значения будут удалены.'), 'scope': t('Выбранный справочник; проверьте поля, которые его используют.'), 'undo': t('Восстановления нет; сохраните нужные значения заранее.')}))) return;
  try {
    await api.deleteDirectory(selectedDir.value.id);
    selectedId.value = null;
    await loadDirectories(false);
    toast.success(t('Справочник удалён'));
  } catch (e) { fail(e); }
}

async function addValue(): Promise<void> {
  if (selectedId.value == null) return;
  const value = newValue.value.trim();
  if (!value) return;
  try {
    const v = await api.addDirValue(selectedId.value, value, newColor.value || null);
    values.value = [...values.value, v];
    newValue.value = '';
    newColor.value = DEFAULT_COLOR;
    await refreshCount();
  } catch (e) { fail(e); }
}

async function saveValueText(v: DirectoryValue): Promise<void> {
  const text = v.value.trim();
  if (!text || text === v.value) { v.value = text || v.value; }
  if (!text) return;
  try {
    await api.updateDirValue(v.id, { value: text });
  } catch (e) { fail(e); await loadValues(); }
}

async function saveValueColor(v: DirectoryValue, color: string): Promise<void> {
  try {
    const updated = await api.updateDirValue(v.id, { color });
    v.color = updated.color;
  } catch (e) { fail(e); await loadValues(); }
}

async function deleteValue(v: DirectoryValue): Promise<void> {
  try {
    await api.deleteDirValue(v.id);
    values.value = values.value.filter((x) => x.id !== v.id);
    await refreshCount();
  } catch (e) { fail(e); }
}

/** Подтянуть актуальные valueCount в левый список без перевыбора. */
async function refreshCount(): Promise<void> {
  try { directories.value = await api.directories(); } catch { /* счётчик не критичен */ }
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
  <div v-if="error" class="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">{{ error }}</div>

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
          <Input v-model="newDirName" :placeholder="t('Новый справочник')" class="h-9" @keyup.enter="createDirectory" />
          <Button size="sm" class="shrink-0" :disabled="!newDirName.trim()" @click="createDirectory">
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
            <Input v-model="newValue" :placeholder="t('Новое значение')" class="h-9 flex-1" @keyup.enter="addValue" />
            <Button size="sm" class="shrink-0" :disabled="!newValue.trim()" @click="addValue">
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
            <li v-if="!values.length" class="py-8 text-center text-sm text-muted-foreground"> {{ t('В справочнике пока нет значений') }} </li>
          </ul>
        </CardContent>
      </template>
      <CardContent v-else class="py-16 text-center text-sm text-muted-foreground"> {{ t('Выберите справочник слева или создайте новый') }} </CardContent>
    </Card>
  </div>
</template>
