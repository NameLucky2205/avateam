<script setup lang="ts">
// Поле с подсказками DaData: организации, адреса, банки.
//
// Один компонент на три справочника: разница только в ручке API и в том, что
// показывать второй строкой. Выбор отдаём наверх целиком — карточка сама решает,
// какие поля из подсказки заполнить.
//
// Запросы идут через наш API: ключ DaData платный и в браузере ему не место.
import { onBeforeUnmount, ref, watch } from 'vue';
import { api } from '../api';
import { Loader2, Search } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { t } from '@/i18n';

export type SuggestKind = 'party' | 'address' | 'bank';

const props = defineProps<{
  kind: SuggestKind;
  placeholder?: string;
  /** Подпись над полем — чтобы было понятно, что именно ищем. */
  label?: string;
}>();

const emit = defineEmits<{ (e: 'pick', suggestion: Record<string, unknown>): void }>();

/** Меньше двух знаков DaData отвечает мусором, а счётчик запросов тратится. */
const MIN_QUERY = 2;
/** Пауза после последнего нажатия: иначе на каждую букву уходит запрос. */
const DEBOUNCE_MS = 300;

const query = ref('');
const items = ref<Array<Record<string, unknown>>>([]);
const loading = ref(false);
const error = ref('');
const open = ref(false);
let timer: ReturnType<typeof setTimeout> | null = null;
/** Номер запроса: ответ на устаревший запрос не должен перебивать свежий. */
let seq = 0;

async function search(text: string): Promise<void> {
  const mine = ++seq;
  loading.value = true;
  error.value = '';
  try {
    const found = await api.dadata(props.kind, text);
    if (mine !== seq) return;
    items.value = found;
    open.value = true;
  } catch (e) {
    if (mine !== seq) return;
    items.value = [];
    error.value = e instanceof Error ? e.message : t('Подсказки недоступны');
    open.value = true;
  } finally {
    if (mine === seq) loading.value = false;
  }
}

watch(query, (text) => {
  if (timer) clearTimeout(timer);
  const trimmed = text.trim();
  if (trimmed.length < MIN_QUERY) {
    items.value = [];
    error.value = '';
    open.value = false;
    return;
  }
  timer = setTimeout(() => { void search(trimmed); }, DEBOUNCE_MS);
});

onBeforeUnmount(() => { if (timer) clearTimeout(timer); });

function pick(item: Record<string, unknown>): void {
  emit('pick', item);
  // Поле поиска — инструмент, а не значение: после выбора очищаем, чтобы
  // не создавать впечатление, будто в нём что-то сохранено.
  query.value = '';
  items.value = [];
  open.value = false;
}

/** Вторая строка подсказки: чем именно эта запись отличается от соседней. */
function hint(item: Record<string, unknown>): string {
  if (props.kind === 'party') {
    const parts = [
      item.inn ? t('ИНН {v0}', { v0: String(item.inn) }) : '',
      item.kpp ? t('КПП {v0}', { v0: String(item.kpp) }) : '',
      typeof item.status === 'string' ? item.status : '',
      typeof item.address === 'string' ? item.address : '',
    ];
    return parts.filter(Boolean).join(' · ');
  }
  if (props.kind === 'bank') {
    const parts = [item.bic ? t('БИК {v0}', { v0: String(item.bic) }) : '', typeof item.address === 'string' ? item.address : ''];
    return parts.filter(Boolean).join(' · ');
  }
  return typeof item.postalCode === 'string' ? t('Индекс {v0}', { v0: item.postalCode }) : '';
}

/** Ликвидированную организацию видно сразу, а не после подписания договора. */
function alarming(item: Record<string, unknown>): boolean {
  return props.kind === 'party' && typeof item.status === 'string' && item.status !== 'Действующая';
}
</script>

<template>
  <div class="relative">
    <label v-if="label" class="mb-1 block text-xs text-muted-foreground">{{ label }}</label>
    <div class="relative">
      <Search class="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
      <input
        v-model="query"
        type="text"
        class="h-9 w-full rounded-md border border-border bg-background pl-7 pr-8 text-sm outline-none placeholder:text-muted-foreground focus:border-primary"
        :placeholder="placeholder"
        @focus="items.length && (open = true)"
        @keydown.esc="open = false"
      />
      <Loader2 v-if="loading" class="absolute right-2 top-1/2 size-3.5 -translate-y-1/2 animate-spin text-muted-foreground" />
    </div>

    <div
      v-if="open"
      class="absolute z-40 mt-1 max-h-72 w-full overflow-y-auto rounded-popover border border-border bg-popover shadow-popover"
    >
      <p v-if="error" class="px-3 py-2 text-xs text-destructive">{{ error }}</p>
      <p v-else-if="!items.length && !loading" class="px-3 py-2 text-xs text-muted-foreground">{{ t('Ничего не нашлось') }}</p>
      <Button
        v-for="(item, i) in items"
        :key="i"
        type="button"
        variant="ghost"
        size="default"
        class="block h-auto w-full justify-start rounded-none border-0 border-b border-border/50 px-3 py-2 text-left font-normal last:border-0 hover:bg-accent"
        @click="pick(item)"
      >
        <span class="block truncate text-sm" :class="alarming(item) ? 'text-destructive' : ''">
          {{ item.value }}
        </span>
        <span v-if="hint(item)" class="block truncate text-[11px] text-muted-foreground">{{ hint(item) }}</span>
      </Button>
    </div>
  </div>
</template>
