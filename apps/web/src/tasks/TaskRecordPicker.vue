<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { api } from '../api';
import { t } from '@/i18n';
const props = withDefaults(defineProps<{ modelValue: number[]; types: string[]; label: string; multiple?: boolean }>(), { multiple: false });
const emit = defineEmits<{ (event: 'update:modelValue', value: number[]): void }>();
const query = ref('');
const results = ref<Array<{ id: number; title: string }>>([]);
const names = ref<Record<number, string>>({});
const error = ref('');
const loading = ref(false);
let timer: ReturnType<typeof setTimeout> | undefined;
let generation = 0;
watch(() => props.modelValue, async (ids) => {
  for (const id of ids) {
    if (names.value[id]) continue;
    try { const record = await api.record(id); names.value = { ...names.value, [id]: record.title }; }
    catch { names.value = { ...names.value, [id]: t('Недоступная запись #{v0}', { v0: id }) }; }
  }
}, { immediate: true, deep: true });
watch(query, () => {
  clearTimeout(timer);
  const ticket = ++generation;
  if (!query.value.trim()) { results.value = []; loading.value = false; return; }
  timer = setTimeout(async () => {
    loading.value = true; error.value = '';
    try {
      const pages = await Promise.all(props.types.map((objectTypeKey) => api.searchRecords({ objectTypeKey, limit: 20,
        filter: { logic: 'AND', items: [{ field: 'title', op: 'contains', value: query.value.trim() }] } })));
      if (ticket !== generation) return;
      results.value = pages.flatMap((page) => page.data).map((record) => ({ id: record.id, title: record.title }));
    } catch (e) { if (ticket === generation) error.value = e instanceof Error ? e.message : t('Не удалось найти записи'); }
    finally { if (ticket === generation) loading.value = false; }
  }, 250);
});
onBeforeUnmount(() => { clearTimeout(timer); generation += 1; });
function select(record: { id: number; title: string }): void {
  names.value = { ...names.value, [record.id]: record.title };
  emit('update:modelValue', props.multiple ? [...new Set([...props.modelValue, record.id])] : [record.id]);
  query.value = ''; results.value = [];
}
</script>

<template>
  <div class="space-y-1">
    <label class="block text-xs text-muted-foreground">{{ label }}<Input v-model="query" :aria-label="label" :placeholder="t('Поиск по названию…')" /></label>
    <div class="flex flex-wrap gap-1"><span v-for="id in modelValue" :key="id" class="inline-flex items-center gap-1 rounded border px-2 py-1 text-xs">{{ names[id] || t('Загрузка…') }}<Button type="button" variant="ghost" size="icon-xs" class="size-5 rounded text-muted-foreground" :aria-label="t('Убрать {v0}', { v0: names[id] || t('запись') })" @click="emit('update:modelValue', modelValue.filter((item) => item !== id))">×</Button></span></div>
    <p v-if="loading" class="text-xs text-muted-foreground" role="status">{{ t('Поиск…') }}</p><p v-if="error" class="text-xs text-destructive" role="alert">{{ error }}</p>
    <ul v-if="results.length" class="max-h-40 overflow-y-auto rounded border bg-background p-1"><li v-for="record in results" :key="record.id"><Button type="button" variant="ghost" size="xs" class="h-auto min-w-0 w-full justify-start rounded px-2 py-1 text-left text-xs font-normal whitespace-normal focus-visible:focus-ring-inset" @click="select(record)">{{ record.title }}</Button></li></ul>
  </div>
</template>
