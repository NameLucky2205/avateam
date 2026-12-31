<script setup lang="ts">
// Поле адресов композера (Кому/Копия/СК): готовые адреса — чипами, набираемый —
// в поле ввода, с автодополнением.
//
// v-model по-прежнему строка «a@x.ru, b@y.ru» — её ждут композер и сервер.
//
// Жучок №114: поле было голым текстом. Enter ничего не делал, запятую после
// адреса ставил только выбор подсказки, и второй адрес, вписанный следом,
// склеивался с первым или затирал его. Теперь Enter, запятая, точка с запятой
// и уход из поля превращают набранное в чип; Backspace в пустом поле
// возвращает последний чип в правку; крестик убирает адрес.
//
// Жучок №195: подсказка открывалась снова уже после выбора адреса — ответ на
// запрос, ушедший до выбора, приходил позже и разворачивал список поверх поля
// «Тема». Закрытие теперь отменяет и ожидающий, и уже отправленный запрос.
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { api, type MailContactSuggestion } from '../api';
import { addrFull } from './mail-types';
import { addChip, chipsFromValue, composeAddresses, isEmailLike, splitTyped } from './address-chips';
import { X } from '@/components/icons';
import { t } from '@/i18n';

const props = defineProps<{
  modelValue: string;
  placeholder?: string;
}>();

const emit = defineEmits<{ (e: 'update:modelValue', value: string): void }>();

const SUGGEST_DEBOUNCE_MS = 200;
const MIN_QUERY_LEN = 2;
const BLUR_CLOSE_MS = 120;

const chips = ref<string[]>([]);
const draft = ref('');
const inputEl = ref<HTMLInputElement | null>(null);
const suggestions = ref<readonly MailContactSuggestion[]>([]);
const suggestionsQuery = ref('');
const open = ref(false);
const activeIndex = ref(-1);
const listId = `address-suggest-${Math.random().toString(36).slice(2)}`;

let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let blurTimer: ReturnType<typeof setTimeout> | null = null;
let requestSeq = 0;

const composed = computed(() => composeAddresses(chips.value, draft.value));

// Значение извне (ответ, «Ответить всем», черновик) — все адреса сразу чипами.
// Своё же значение, вернувшееся через v-model, не трогаем.
watch(
  () => props.modelValue,
  (v) => {
    if (v === composed.value) return;
    chips.value = chipsFromValue(v);
    draft.value = '';
    close();
  },
  { immediate: true },
);

function publish(): void {
  emit('update:modelValue', composed.value);
}

function onInput(e: Event): void {
  const typed = (e.target as HTMLInputElement).value;
  const next = splitTyped(chips.value, typed);
  chips.value = next.chips;
  draft.value = next.draft;
  // Разделитель уже превратил адрес в чип — в поле остаётся только хвост.
  if (inputEl.value && inputEl.value.value !== next.draft) inputEl.value.value = next.draft;
  publish();
  scheduleSuggest();
}

/** Набранное — в чип. */
function commitDraft(): void {
  if (!draft.value.trim()) return;
  chips.value = addChip(chips.value, draft.value);
  draft.value = '';
  publish();
}

function removeChip(index: number): void {
  chips.value = chips.value.filter((_, i) => i !== index);
  publish();
  inputEl.value?.focus();
}

function scheduleSuggest(): void {
  // Сразу скрываем прежние подсказки и инвалидируем ушедший запрос, чтобы
  // нажатие Enter не подставило устаревшего получателя во время дебаунса/запроса (#765).
  close();
  const q = draft.value.trim();
  if (q.length < MIN_QUERY_LEN) return;
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    void fetchSuggest(q);
  }, SUGGEST_DEBOUNCE_MS);
}

async function fetchSuggest(q: string): Promise<void> {
  const seq = ++requestSeq;
  try {
    const result = await api.mail.suggestContacts(q);
    // Ответ устарел: после него набрали другое или список уже закрыли.
    if (seq !== requestSeq || q !== draft.value.trim()) return;
    suggestions.value = result;
    suggestionsQuery.value = q;
    open.value = result.length > 0;
    activeIndex.value = result.length > 0 ? 0 : -1;
  } catch {
    if (seq !== requestSeq) return;
    close();
  }
}

function choose(s: MailContactSuggestion): void {
  chips.value = addChip(chips.value, s.email);
  draft.value = '';
  publish();
  close();
}

function close(): void {
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = null;
  requestSeq += 1;   // ответ уже ушедшего запроса список не откроет
  open.value = false;
  suggestions.value = [];
  suggestionsQuery.value = '';
  activeIndex.value = -1;
}

function onKeydown(e: KeyboardEvent): void {
  const currentDraft = draft.value.trim();
  const listShown = open.value && suggestions.value.length > 0 && suggestionsQuery.value === currentDraft;
  if (listShown && e.key === 'ArrowDown') {
    e.preventDefault();
    activeIndex.value = (activeIndex.value + 1) % suggestions.value.length;
    return;
  }
  if (listShown && e.key === 'ArrowUp') {
    e.preventDefault();
    activeIndex.value = (activeIndex.value - 1 + suggestions.value.length) % suggestions.value.length;
    return;
  }
  if (e.key === 'Escape') {
    close();
    return;
  }
  if (e.key === 'Enter') {
    const s = listShown ? suggestions.value[activeIndex.value] : undefined;
    if (s) {
      e.preventDefault();
      choose(s);
    } else if (currentDraft) {
      e.preventDefault();
      commitDraft();
      close();
    }
    return;
  }
  if (e.key === 'Backspace' && !draft.value && chips.value.length > 0) {
    // Последний адрес — обратно в поле: поправить опечатку, а не набирать заново.
    e.preventDefault();
    const last = chips.value[chips.value.length - 1] ?? '';
    chips.value = chips.value.slice(0, -1);
    draft.value = last;
    close();
    publish();
  }
}

// Уход из поля: подсказку закрываем, набранное — в чип. С задержкой, чтобы
// успел сработать щелчок по пункту подсказки.
function onBlur(): void {
  blurTimer = setTimeout(() => {
    blurTimer = null;
    close();
    commitDraft();
  }, BLUR_CLOSE_MS);
}

function onFocus(): void {
  if (blurTimer) clearTimeout(blurTimer);
  blurTimer = null;
}

onBeforeUnmount(() => {
  if (debounceTimer) clearTimeout(debounceTimer);
  if (blurTimer) clearTimeout(blurTimer);
});
</script>

<template>
  <div class="relative min-w-0 flex-1">
    <!-- Обёртка выглядит как поле ввода: чипы и набираемый адрес в одной строке.
         Щелчок по свободному месту фокусирует поле через <label> «Кому» вокруг. -->
    <div
      class="flex min-h-9 min-w-0 flex-wrap items-center gap-1 overflow-hidden rounded-md border border-input bg-background px-2 py-1 text-sm focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/40"
    >
      <!-- Крестик — не нативный тег кнопки: поле лежит внутри <label> «Кому», и щелчок по
           подписи достался бы первой кнопке, то есть убрал бы первый адрес. -->
      <span
        v-for="(addr, i) in chips"
        :key="`${addr}-${i}`"
        class="inline-flex max-w-full items-center gap-1 rounded-full border px-2 py-0.5 text-xs"
        :class="isEmailLike(addr)
          ? 'border-border bg-muted/60 text-foreground'
          : 'border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] text-[var(--tone-danger-fg)]'"
        :title="isEmailLike(addr) ? addr : t('Адрес выглядит неверным: {v0}', { v0: addr })"
        data-address-chip
      >
        <span class="min-w-0 truncate">{{ addr }}</span>
        <span
          role="button"
          tabindex="0"
          class="grid size-4 shrink-0 cursor-pointer place-items-center rounded-full text-muted-foreground transition-colors hover:bg-muted-foreground/15 hover:text-foreground"
          :aria-label="t('Убрать адрес {v0}', { v0: addr })"
          @mousedown.prevent
          @click.stop.prevent="removeChip(i)"
          @keydown.enter.prevent="removeChip(i)"
          @keydown.space.prevent="removeChip(i)"
        ><X class="size-3" /></span>
      </span>
      <input
        ref="inputEl"
        :value="draft"
        :placeholder="chips.length ? '' : placeholder"
        class="h-7 min-w-0 max-w-full grow basis-16 bg-transparent text-sm outline-none placeholder:text-muted-foreground sm:basis-32"
        autocomplete="off"
        role="combobox"
        aria-autocomplete="list"
        :aria-expanded="open"
        :aria-controls="listId"
        @input="onInput"
        @keydown="onKeydown"
        @focus="onFocus"
        @blur="onBlur"
      />
    </div>

    <ul
      v-if="open && suggestions.length"
      :id="listId"
      class="absolute left-0 right-0 top-full z-50 mt-1 max-h-60 overflow-y-auto rounded-popover border border-border bg-popover p-1 shadow-popover"
      role="listbox"
    >
      <li
        v-for="(s, i) in suggestions"
        :key="`${s.email}-${i}`"
        role="option"
        tabindex="-1"
        :aria-selected="i === activeIndex"
        class="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm transition-colors"
        :class="i === activeIndex ? 'bg-primary/10 text-primary' : 'text-foreground hover:bg-row-hover'"
        @mousedown.prevent="choose(s)"
        @mouseenter="activeIndex = i"
      >
        <span class="grid size-7 shrink-0 place-items-center rounded-full bg-muted text-xs font-medium text-muted-foreground">
          {{ (s.name || s.email).slice(0, 1).toUpperCase() }}
        </span>
        <span class="min-w-0 flex-1 truncate" :title="addrFull(s)">
          <span v-if="s.name" class="font-medium">{{ s.name }}</span>
          <span :class="s.name ? 'text-muted-foreground' : ''">
            {{ s.name ? ` <${s.email}>` : s.email }}
          </span>
        </span>
      </li>
    </ul>
  </div>
</template>
