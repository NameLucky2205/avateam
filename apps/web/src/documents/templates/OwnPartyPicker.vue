<script setup lang="ts">
/**
 * «Наша организация» для договоров: поиск по справочнику контрагентов по
 * названию или ИНН. Было поле «номер записи» — его надо было подсмотреть в
 * адресе карточки, и на проде оно так и осталось пустым.
 */
import { ref, watch } from 'vue';
import { api } from '@/api';
import { Button } from '@/components/ui/button';
import { t } from '@/i18n';

const props = defineProps<{ modelValue: number | null; disabled?: boolean }>();
const emit = defineEmits<{ 'update:modelValue': [value: number | null] }>();

interface Option { id: number; title: string; inn: string | null }
const query = ref('');
const options = ref<Option[]>([]);
const chosen = ref<Option | null>(null);
const searching = ref(false);
let timer: ReturnType<typeof setTimeout> | undefined;

const SEARCH_DELAY_MS = 300;
const optionOf = (row: { id: number; title: string | null; data?: Record<string, unknown> | null }): Option =>
  ({ id: Number(row.id), title: row.title ?? `#${row.id}`, inn: typeof row.data?.inn === 'string' ? row.data.inn : null });

watch(() => props.modelValue, async (id) => {
  if (id == null) { chosen.value = null; return; }
  if (chosen.value?.id === id) return;
  try { chosen.value = optionOf(await api.record(id)); } catch { chosen.value = { id, title: t('#{v0} — карточка недоступна', { v0: id }), inn: null }; }
}, { immediate: true });

watch(query, (text) => {
  clearTimeout(timer);
  const q = text.trim();
  if (q.length < 2) { options.value = []; return; }
  timer = setTimeout(async () => {
    searching.value = true;
    try {
      const field = /^\d{4,}$/.test(q) ? 'data.inn' : 'title';
      const result = await api.searchRecords({
        objectTypeKey: 'counterparty', limit: 10,
        filter: { logic: 'AND', items: [{ field, op: field === 'title' ? 'contains' : 'startswith', value: q }] },
      });
      options.value = result.data.map(optionOf);
    } catch { options.value = []; } finally { searching.value = false; }
  }, SEARCH_DELAY_MS);
});

function pick(option: Option | null): void {
  chosen.value = option;
  query.value = '';
  options.value = [];
  emit('update:modelValue', option?.id ?? null);
}
</script>

<template>
  <div class="grid gap-1">
    <div v-if="chosen" class="flex items-center gap-2">
      <span class="truncate">{{ chosen.title }}<span v-if="chosen.inn" class="text-muted-foreground"> {{ t('· ИНН') }} {{ chosen.inn }}</span></span>
      <Button v-if="!disabled" type="button" variant="link" size="xs" class="h-auto min-h-6 shrink-0 px-0 py-0 text-xs" @click="pick(null)">{{ t('сменить') }}</Button>
    </div>
    <template v-else>
      <input v-model="query" type="search" class="h-9 rounded-md border bg-background px-2" :disabled="disabled"
        :placeholder="t('Название или ИНН')" :aria-label="t('Найти нашу организацию')">
      <p v-if="searching" class="text-xs text-muted-foreground" role="status">{{ t('Ищем…') }}</p>
      <ul v-else-if="options.length" class="max-h-48 overflow-y-auto rounded-md border">
        <li v-for="option in options" :key="option.id">
          <Button type="button" variant="ghost" size="sm" class="h-auto min-h-7 w-full justify-start rounded-none px-2 py-1 text-left font-normal whitespace-normal" @click="pick(option)">
            {{ option.title }}<span v-if="option.inn" class="text-muted-foreground"> {{ t('· ИНН') }} {{ option.inn }}</span>
          </Button>
        </li>
      </ul>
      <p v-else-if="query.trim().length >= 2" class="text-xs text-muted-foreground">{{ t('Не нашли — заведите карточку в справочнике контрагентов.') }}</p>
    </template>
  </div>
</template>
