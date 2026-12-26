<script setup lang="ts">
// Поле-ссылка на запись (типы «Контакт», «Задача», «Проект»): выбор поиском.
//
// Такие поля рисовались обычным полем ввода, хотя сервер хранит в них номер
// записи и на любой текст отвечает «должно быть ссылкой (id записи)» — та же
// причина, что у поля «Пользователи» (жучок №113). Номер записи знать не
// нужно: ищем по названию среди записей нужного типа.
import { onUnmounted, ref, watch } from 'vue';
import { api, type SearchHit } from '../api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { t } from '@/i18n';

const props = defineProps<{
  /** Тип записей, среди которых ищем: contact, task, project. */
  objectTypeKey: string;
  /** Текущее значение — номер записи. */
  value: number | null;
  /** Не предлагать саму запись, в карточке которой поле. */
  excludeId?: number;
  /** Запретить правку (field_permissions / только чтение). */
  disabled?: boolean;
}>();

const emit = defineEmits<{
  (e: 'pick', id: number | null): void;
  (e: 'open', id: number): void;
}>();

const SEARCH_DELAY_MS = 300;
const HITS_LIMIT = 8;
const MIN_QUERY = 2;

const picking = ref(false);
const query = ref('');
const hits = ref<Array<Pick<SearchHit, 'id' | 'title'>>>([]);
let seq = 0;
let timer: ReturnType<typeof setTimeout> | null = null;

watch(query, (q) => {
  const mine = ++seq;
  if (timer) clearTimeout(timer);
  timer = setTimeout(async () => {
    const term = q.trim();
    if (term.length < MIN_QUERY) { hits.value = []; return; }
    try {
      const res = await api.searchRecords({
        objectTypeKey: props.objectTypeKey, limit: HITS_LIMIT,
        filter: { logic: 'AND', items: [{ field: 'title', op: 'contains', value: term }] },
      });
      if (mine === seq) hits.value = res.data.filter((h) => h.id !== props.excludeId);
    } catch {
      if (mine === seq) hits.value = [];
    }
  }, SEARCH_DELAY_MS);
});

onUnmounted(() => { if (timer) clearTimeout(timer); seq++; });

function pick(id: number | null): void {
  emit('pick', id);
  picking.value = false;
  query.value = '';
  hits.value = [];
}
</script>

<template>
  <div class="flex flex-col gap-1">
    <div class="flex min-h-9 items-center gap-2">
      <Button
        v-if="value != null"
        type="button"
        variant="link"
        size="xs"
        class="h-auto min-w-0 max-w-full justify-start p-0 text-left text-sm font-normal"
        @click="emit('open', value)"
      ><span class="truncate">#{{ value }}</span></Button>
      <span v-else class="text-sm text-muted-foreground">—</span>
      <Button
        v-if="!disabled"
        type="button"
        variant="ghost"
        size="xs"
        class="h-auto shrink-0 rounded px-1.5 py-0.5 text-xs font-normal text-muted-foreground hover:text-foreground"
        @click="picking = !picking"
      >{{ value != null ? t('сменить') : t('указать') }}</Button>
      <Button
        v-if="!disabled && value != null"
        type="button"
        variant="ghost"
        size="xs"
        class="h-auto shrink-0 rounded px-1.5 py-0.5 text-xs font-normal text-muted-foreground hover:bg-[var(--v5b-destructive-soft-bg)] hover:text-[var(--v5b-destructive-soft-fg)]"
        @click="pick(null)"
      >{{ t('убрать') }}</Button>
    </div>
    <div v-if="picking && !disabled" class="flex flex-col gap-1">
      <Input v-model="query" class="h-8 text-xs" :placeholder="t('Найти по названию…')" :aria-label="t('Найти запись')" />
      <Button
        v-for="hit in hits" :key="hit.id"
        type="button"
        variant="ghost"
        size="xs"
        class="h-auto w-full justify-start rounded px-2 py-1 text-left text-xs font-normal"
        @click="pick(hit.id)"
      ><span class="truncate">#{{ hit.id }} · {{ hit.title }}</span></Button>
      <p v-if="query.trim().length >= MIN_QUERY && !hits.length" class="px-2 text-xs text-muted-foreground">{{ t('Ничего не найдено') }}</p>
    </div>
  </div>
</template>
