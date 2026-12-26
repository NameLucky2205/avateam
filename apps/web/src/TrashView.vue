<script setup lang="ts">
// Корзина: мягко удалённые записи (records.deleted_at), видимые viewer'у —
// та же RBAC-видимость, что и у сквозного поиска (см. api.trash() →
// GET /api/records/trash → listTrash в records.ts). Открыть удалённую запись
// нельзя (getRecord её больше не отдаёт), поэтому карточка здесь read-only:
// заголовок, тип, статус, момент удаления и кнопка «Восстановить».
//
// Физически строки чистит воркер не раньше чем через 30 дней после удаления
// (worker.ts: sweepDeletedRecords) — до этого восстановление всегда доступно.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { token } from './auth';
import { confirmAction } from './lib/action-help';
import { api, type RecordFull } from './api';
import { formatDateTime } from './records/record-detail';
import { restoreToast } from './records/trash-restore';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { RotateCcw, Loader2, GlassIcon } from '@/components/icons';
import { toast } from '@/components/ui/sonner';
import { t as tr, intlLocale } from '@/i18n';

const ALL_TYPES = '__all__';

const emit = defineEmits<{ (e: 'open-record', id: number): void }>();

const items = ref<RecordFull[]>([]);
const loading = ref(false);
const error = ref('');
// Восстанавливаемые сейчас id — блокируем повторный клик по той же строке,
// остальные остаются кликабельными.
const restoringIds = ref<Set<number>>(new Set());

const selected = ref(new Set<number>());
const restoring = ref(false);
const busy = computed(() => restoring.value || restoringIds.value.size > 0);
const query = ref('');
const type = ref('');
const remote = ref(false);
const typeOptions = ref<Array<{ key: string; name: string }>>([]);
const types = computed(() => {
  const values = new Map(items.value.map(item => [item.objectTypeKey, item.objectTypeName]));
  for (const { key, name } of typeOptions.value) values.set(key, name);
  return [...values].sort((a, b) => a[1].localeCompare(b[1], intlLocale()));
});
const typeSelectValue = computed<string>(() => type.value || ALL_TYPES);
function onTypeChange(value: unknown): void {
  const next = value == null ? '' : String(value);
  type.value = next === ALL_TYPES ? '' : next;
}
function toggleSelected(id: number, checked: boolean): void {
  const next = new Set(selected.value);
  if (checked) next.add(id);
  else next.delete(id);
  selected.value = next;
}
const filtered = computed(() => {
  if (remote.value) return items.value;
  const q = query.value.trim().toLocaleLowerCase('ru');
  const number = q.match(/^(?:№|#|ava-)?\s*(\d+)$/)?.[1];
  return items.value.filter(item => (!type.value || item.objectTypeKey === type.value)
    && (!q || (number && item.id === Number(number)) || item.title?.toLocaleLowerCase('ru').includes(q)));
});
const pageSize = 200;
const hasMore = ref(false);
const cursor = ref<{ at: string; id: number }>();
let disposed = false;
let generation = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
onBeforeUnmount(() => { disposed = true; clearTimeout(timer); });
watch(() => token.value, () => {
  clearTimeout(timer);
  generation++;
  items.value = [];
  typeOptions.value = [];
  selected.value = new Set();
  cursor.value = undefined;
  hasMore.value = loading.value = remote.value = false;
  query.value = type.value = error.value = '';
  if (token.value) void load();
});

watch([query, type], ([, nextType], [, previousType]) => {
  selected.value = new Set();
  // Если вся корзина уже в памяти, фильтр работает сразу и без повторных запросов.
  if (!remote.value) return;
  generation++;
  clearTimeout(timer);
  items.value = [];
  error.value = '';
  hasMore.value = false;
  loading.value = true;
  if (nextType !== previousType) void load();
  else timer = setTimeout(() => { void load(); }, 250);
});

async function load(append = false): Promise<void> {
  if (busy.value || (append && loading.value)) return;
  const id = ++generation;
  const session = token.value;
  const current = () => !disposed && token.value === session && generation === id;
  loading.value = true;
  error.value = '';
  const filter = { q: query.value.trim(), type: type.value };
  const page = append ? cursor.value : undefined;
  const searching = Boolean(filter.q || filter.type);
  try {
    const batch = searching ? await api.trash(pageSize, page, filter) : await api.trash(pageSize, page);
    if (!current()) return;
    const byId = new Map((append ? items.value : []).map(row => [row.id, row]));
    for (const row of batch) byId.set(row.id, row);
    items.value = [...byId.values()];
    // Сохраняем исходную точность PostgreSQL, даже если последнюю строку уже восстановили.
    const last = batch.at(-1);
    cursor.value = last?.trashCursorAt ? { at: last.trashCursorAt, id: last.id } : undefined;
    hasMore.value = batch.length === pageSize && !!cursor.value;
    remote.value = searching || hasMore.value;
    if (!append) selected.value = new Set();
    if (!remote.value) typeOptions.value = [];
    else if (!append && (!searching || !typeOptions.value.length)) {
      const options = await api.trashTypes();
      if (current()) typeOptions.value = options;
    }
  } catch (e) {
    if (current()) error.value = (e as Error).message;
  } finally {
    if (current()) loading.value = false;
  }
}

function removeRestored(id: number): void {
  items.value = items.value.filter(item => item.id !== id);
  selected.value.delete(id);
}

async function restoreSelected(): Promise<void> {
  if (busy.value || loading.value) return;
  const ids = filtered.value.filter(item => selected.value.has(item.id)).map(item => item.id);
  const session = token.value;
  if (!ids.length || !session) return;
  const active = () => !disposed && token.value === session;
  restoring.value = true;
  try {
    if (!await confirmAction(tr('Восстановить выбранные записи?'), {
      effect: tr('Записи вернутся на прежнее место.'),
      scope: tr('Выбрано записей в Корзине — {v0}. Права проверяются для каждой записи.', { v0: ids.length }),
      undo: tr('Если потребуется, записи можно снова переместить в Корзину.'),
    }, { confirmLabel: tr('Восстановить') })) return;
    let restored = 0;
    let attempted = 0;
    for (const id of ids) {
      if (!active()) return;
      attempted++;
      try {
        await api.restoreRecord(id);
        if (!active()) return;
        removeRestored(id);
        restored++;
      } catch (e) {
        if ((e as { status?: number } | null)?.status === 401) break;
      }
    }
    if (!active()) return;
    const result = tr('Восстановлено {v0} из {v1}', { v0: restored, v1: ids.length });
    if (attempted < ids.length) toast.error(result, { description: tr('Сессия истекла. Пропущено записей — {v0}.', { v0: ids.length - attempted }) });
    else if (restored < ids.length) toast.error(result, { description: tr('Остальные записи остались выбраны. Проверьте права или обновите список.') });
    else toast.success(result);
  } finally {
    restoring.value = false;
  }
}

async function restore(rec: RecordFull): Promise<void> {
  if (restoringIds.value.has(rec.id)) return;
  restoringIds.value = new Set(restoringIds.value).add(rec.id);
  try {
    await api.restoreRecord(rec.id);
    removeRestored(rec.id);
    const t = restoreToast(rec);
    toast.success(t.message, {
      description: t.description,
      action: { label: tr('Открыть'), onClick: () => emit('open-record', rec.id) },
    });
  } catch (e) {
    toast.error((e as Error).message);
  } finally {
    const next = new Set(restoringIds.value);
    next.delete(rec.id);
    restoringIds.value = next;
  }
}

onMounted(() => load());
</script>

<template>
  <div class="mx-auto max-w-4xl">
    <header class="mb-5 flex items-center gap-3">
      <GlassIcon name="trash" :size="34" />
      <div class="min-w-0">
        <h2 class="text-lg font-semibold leading-tight text-foreground">{{ tr('Корзина') }}</h2>
        <p class="text-xs text-muted-foreground"> {{ tr('Удалённые записи хранятся 30 дней, затем удаляются насовсем') }} </p>
      </div>
      <div class="flex-1"></div>
      <Button
        type="button"
        variant="outline"
        size="sm"
        :disabled="busy || loading"
        @click="load()"
      >
        <GlassIcon name="refresh" :size="17" :class="{ 'animate-spin': loading }" /> {{ tr('Обновить') }} </Button>
    </header>

    <div
      v-if="error"
      class="mb-4 flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2.5 text-sm text-destructive"
    >
      <GlassIcon name="alert" :size="18" class="mt-0.5 shrink-0" />
      <span>{{ error }}</span>
    </div>

    <div v-if="items.length || remote || query || type" class="mb-4 flex flex-wrap items-center gap-2">
      <input v-model="query" type="search" :aria-label="tr('Поиск по названию или номеру')" :placeholder="tr('Название или номер')" maxlength="200"
        :disabled="busy || (loading && !remote)" class="h-9 min-w-0 flex-1 basis-52 rounded-md border bg-background px-3 text-sm" />
      <Select
        :model-value="typeSelectValue"
        :disabled="busy || (loading && !remote)"
        @update:model-value="onTypeChange"
      >
        <SelectTrigger :aria-label="tr('Тип записи')" class="h-9 w-auto min-w-[160px] max-w-full">
          <SelectValue :placeholder="tr('Все типы')" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem :value="ALL_TYPES">{{ tr('Все типы') }}</SelectItem>
          <SelectItem v-for="[key, label] in types" :key="key" :value="key">{{ label }}</SelectItem>
        </SelectContent>
      </Select>
      <Button v-if="selected.size" size="sm" :disabled="busy || loading" @click="restoreSelected"> {{ tr('Восстановить выбранные (') }}{{ selected.size }})
      </Button>
    </div>

    <div v-if="loading && !items.length" class="grid gap-2">
      <div v-for="i in 5" :key="i" class="h-14 animate-pulse rounded-lg bg-skeleton"></div>
    </div>

    <div
      v-else-if="!items.length && !hasMore && !error && !query && !type"
      class="grid place-items-center rounded-card border border-dashed border-border bg-card px-6 py-20 text-center"
    >
      <GlassIcon name="trash" :size="56" class="mb-4" />
      <p class="text-base font-semibold text-foreground">{{ tr('Корзина пуста') }}</p>
      <p class="mt-1.5 max-w-md text-sm text-muted-foreground"> {{ tr('Удалённые записи появляются здесь и ждут восстановления 30 дней.') }} </p>
    </div>

    <p v-else-if="!error && !filtered.length && (query || type)" role="status" class="py-4 text-sm">{{ tr('Ничего не найдено.') }}</p>
    <ul v-else class="flex flex-col gap-2">
      <li
        v-for="rec in filtered"
        :key="rec.id"
        class="flex flex-wrap items-center gap-3 rounded-card border border-border bg-card px-3.5 py-2.5"
      >
        <Checkbox
          :model-value="selected.has(rec.id)"
          :aria-label="tr('Выбрать №{v0}', { v0: rec.id })"
          :disabled="busy || loading"
          @update:model-value="(val) => toggleSelected(rec.id, val === true)"
        />
        <div class="min-w-0 flex-1 basis-56">
          <div class="flex flex-wrap items-center gap-2">
            <span class="text-xs text-muted-foreground">№{{ rec.id }}</span>
            <span class="truncate text-sm font-medium text-foreground">{{ rec.title || tr('Без названия') }}</span>
            <Badge variant="outline" class="shrink-0 text-xs uppercase">{{ rec.objectTypeName }}</Badge>
            <Badge v-if="rec.statusName" variant="secondary" class="shrink-0 text-xs">{{ rec.statusName }}</Badge>
          </div>
          <p class="mt-0.5 text-xs text-muted-foreground">{{ tr('Удалена') }} {{ formatDateTime(rec.deletedAt) }}
            <template v-if="rec.deletedByName"> · {{ rec.deletedByName }}</template>
          </p>
        </div>
        <Button
          size="sm" variant="outline"
          :disabled="restoring || loading || restoringIds.has(rec.id)"
          @click="restore(rec)"
        >
          <Loader2 v-if="restoringIds.has(rec.id)" class="size-4 animate-spin" />
          <RotateCcw v-else class="size-4" /> {{ tr('Восстановить') }} </Button>
      </li>
    </ul>
    <div v-if="hasMore" class="mt-4 flex flex-wrap items-center gap-3 text-sm"> {{ tr('Загружено записей —') }} {{ items.length }}
      <Button variant="outline" :disabled="busy || loading" @click="load(true)">{{ tr('Загрузить ещё') }}</Button>
    </div>
  </div>
</template>
