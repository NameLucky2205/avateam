<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import {
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle,
} from 'reka-ui';
import {
  CornerDownLeft,
  ArrowRight,
  Folder,
  GlassIcon,
  glassIconForKey,
  type GlassIconName,
} from '@/components/icons';
import { api, type EventHit, type SearchHit, type WikiHit } from './api';
import { recent, type RecentItem } from './recent';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { t as tr, intlLocale } from '@/i18n';

interface TypeLite {
  key: string;
  name: string;
}

export type PaletteSpecial =
  | 'overview'
  | 'chronicle'
  | 'calendar'
  | 'documents'
  | 'mail'
  | 'channels'
  | 'knowledge'
  | 'dev'
  | 'reports'
  | 'finance'
  | 'assistant'
  | 'admin'
  | 'settings'
  | 'trash'
  | 'help'
  | 'about';

const SPECIAL_SECTIONS = computed<readonly { key: PaletteSpecial; label: string; keywords?: string }[]>(() => [
  { key: 'overview', label: tr('Обзор') },
  { key: 'chronicle', label: tr('Хроника') },
  { key: 'calendar', label: tr('Календарь') },
  { key: 'documents', label: tr('Документы'), keywords: tr('документооборот') },
  { key: 'mail', label: tr('Почта') },
  { key: 'channels', label: tr('Каналы') },
  { key: 'knowledge', label: tr('База знаний'), keywords: tr('вики') },
  { key: 'dev', label: tr('Разработка') },
  { key: 'reports', label: tr('Отчёты') },
  { key: 'finance', label: tr('Финансы') },
  { key: 'assistant', label: tr('ИИ-ассистент'), keywords: tr('ассистент ии ai чат') },
  { key: 'admin', label: tr('Администрирование'), keywords: tr('админ пользователи доступы') },
  { key: 'settings', label: tr('Настройки'), keywords: tr('настройка') },
  { key: 'trash', label: tr('Корзина'), keywords: tr('удалённые') },
  { key: 'help', label: tr('Справка'), keywords: tr('помощь инструкция документация руководство f1 горячие клавиши как сделать') },
  { key: 'about', label: tr('О системе'), keywords: tr('о программе версия') },
]);

const DEFAULT_FALLBACK_SPECIALS: ReadonlySet<PaletteSpecial> = new Set(['channels', 'settings', 'trash', 'help', 'about']);

const props = defineProps<{
  open: boolean;
  types: TypeLite[];
  /** Доступные пользователю системные разделы (с учётом прав sectionOpen / canOpenKnowledge / canFinance). */
  accessibleSpecials?: readonly PaletteSpecial[];
}>();
const emit = defineEmits<{
  (e: 'update:open', value: boolean): void;
  (e: 'go-type', key: string): void;
  (e: 'go-special', value: PaletteSpecial): void;
  (e: 'open-record', id: number, typeKey: string): void;
  (e: 'open-wiki', id: number, space?: 'wiki' | 'helpdesk'): void;
  /** Встреча календаря: открыть календарь на её дне. */
  (e: 'open-event', hit: EventHit): void;
  /**
   * Сообщить о проблеме, не закрывая палитру: кнопка жучка в шапке под
   * модальной палитрой недоступна (жучок №151). Снимок экрана App делает,
   * пока палитра ещё открыта, — с её результатами.
   */
  (e: 'report-bug', query: string): void;
}>();

// --- модель открытия (проксируем v-model:open) ---
const isOpen = computed({
  get: () => props.open,
  set: (v: boolean) => emit('update:open', v),
});

// --- ввод и результаты поиска ---
// Пагинация (tsvector+GIN на бэке, apps/api/src/search.ts): по умолчанию
// страница в 30 результатов, «Показать ещё» догружает следующую поверх текущей
// без потери позиции/скролла — палитра не самая частая точка для >30 хитов, но
// узкий запрос по частой лексеме на большой базе вполне может столько вернуть.
const SEARCH_PAGE_LIMIT = 30;
const query = ref('');
const hits = ref<SearchHit[]>([]);
/** Статьи вики: своё пространство id, поэтому отдельным списком, а не в hits. */
const wikiHits = ref<WikiHit[]>([]);
/** Свои встречи календаря — тоже отдельным списком (жучок №151). */
const eventHits = ref<EventHit[]>([]);
const total = ref(0);
const page = ref(1);
const loading = ref(false);
const loadingMore = ref(false);
/** Текст отказа поиска: пусто — отказа не было (см. runSearch). */
const searchError = ref('');
const activeIndex = ref(0);
const inputRef = ref<HTMLInputElement | null>(null);
const resultsRef = ref<HTMLElement | null>(null);

let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let searchSeq = 0;
let activeTerm = '';

const DEBOUNCE_MS = 200;

const hasMoreHits = computed(() => hits.value.length < total.value);

function clearDebounce(): void {
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
}

async function runSearch(q: string): Promise<void> {
  const term = q.trim();
  activeTerm = term;
  if (!term) {
    hits.value = [];
    wikiHits.value = [];
    eventHits.value = [];
    total.value = 0;
    page.value = 1;
    loading.value = false;
    return;
  }
  const seq = ++searchSeq;
  loading.value = true;
  searchError.value = '';
  try {
    const result = await api.searchEverywhere(term, { page: 1, limit: SEARCH_PAGE_LIMIT });
    // защита от гонок: применяем только последний ответ
    if (seq === searchSeq) {
      hits.value = result.records.data;
      total.value = result.records.meta.total;
      page.value = 1;
      wikiHits.value = result.wiki;
      eventHits.value = result.events ?? [];
    }
  } catch (e) {
    /*
     * Отказ поиска — не «ничего не найдено».
     *
     * При 502 палитра писала «Ничего не найдено», и человек делал вывод, что
     * записей нет, хотя их десятки. Ошибку называем ошибкой.
     */
    if (seq === searchSeq) {
      hits.value = [];
      wikiHits.value = [];
      eventHits.value = [];
      total.value = 0;
      page.value = 1;
      searchError.value = e instanceof Error ? e.message : tr('Поиск не ответил');
    }
  } finally {
    if (seq === searchSeq) loading.value = false;
  }
}

/** Догрузить следующую страницу того же запроса поверх уже показанных хитов. */
async function loadMoreHits(): Promise<void> {
  if (loadingMore.value || !hasMoreHits.value || !activeTerm) return;
  const seq = searchSeq; // тот же поиск — новый ввод отменит через seq-проверку
  const nextPage = page.value + 1;
  loadingMore.value = true;
  try {
    // Догружаем только записи: вики пришла целиком с первой страницей и
    // повторного показа не требует — иначе список статей задвоился бы.
    const { records } = await api.searchEverywhere(activeTerm, { page: nextPage, limit: SEARCH_PAGE_LIMIT });
    if (seq === searchSeq) {
      hits.value = [...hits.value, ...records.data];
      total.value = records.meta.total;
      page.value = nextPage;
    }
  } catch {
    // тихо — «Показать ещё» просто останется кликабельной для повторной попытки
  } finally {
    loadingMore.value = false;
  }
}

watch(query, (q) => {
  clearDebounce();
  debounceTimer = setTimeout(() => void runSearch(q), DEBOUNCE_MS);
});

// --- разделы (быстрая навигация) ---
interface SectionItem {
  id: string;
  label: string;
  searchText: string;
  run: () => void;
}

const sectionItems = computed<SectionItem[]>(() => {
  const term = query.value.trim().toLowerCase();
  const allowed = props.accessibleSpecials !== undefined
    ? new Set<PaletteSpecial>(props.accessibleSpecials)
    : DEFAULT_FALLBACK_SPECIALS;
  const specials: SectionItem[] = SPECIAL_SECTIONS.value
    .filter((s) => allowed.has(s.key))
    .map((s) => ({
      id: `special:${s.key}`,
      label: s.label,
      searchText: `${s.label} ${s.keywords ?? ''}`.toLowerCase(),
      run: () => emit('go-special', s.key),
    }));
  const all: SectionItem[] = [
    ...props.types.map((t) => ({
      id: `type:${t.key}`,
      label: tr('Перейти → {v0}', { v0: t.name }),
      searchText: tr('перейти {v0}', { v0: t.name }).toLowerCase(),
      run: () => emit('go-type', t.key),
    })),
    ...specials,
  ];
  if (!term) return all;
  return all.filter((s) => s.searchText.includes(term));
});

// --- недавние записи (показываем ТОЛЬКО при пустом запросе, перед разделами) ---
const recentItems = computed<RecentItem[]>(() =>
  query.value.trim() ? [] : recent.value,
);

// --- разделение статей базы знаний на «Компания» и «Поддержка» (GitLab #307) ---
const companyWikiHits = computed<WikiHit[]>(() =>
  wikiHits.value.filter((h) => h.space !== 'helpdesk'),
);
const helpdeskWikiHits = computed<WikiHit[]>(() =>
  wikiHits.value.filter((h) => h.space === 'helpdesk'),
);

// --- плоский список для клавиатурной навигации ---
type FlatItem =
  | { kind: 'recent'; item: RecentItem }
  | { kind: 'hit'; hit: SearchHit }
  | { kind: 'wiki'; hit: WikiHit }
  | { kind: 'event'; hit: EventHit }
  | { kind: 'section'; item: SectionItem };

const flatItems = computed<FlatItem[]>(() => [
  ...recentItems.value.map((item) => ({ kind: 'recent' as const, item })),
  ...hits.value.map((hit) => ({ kind: 'hit' as const, hit })),
  ...companyWikiHits.value.map((hit) => ({ kind: 'wiki' as const, hit })),
  ...helpdeskWikiHits.value.map((hit) => ({ kind: 'wiki' as const, hit })),
  ...eventHits.value.map((hit) => ({ kind: 'event' as const, hit })),
  ...sectionItems.value.map((item) => ({ kind: 'section' as const, item })),
]);

// при изменении списка результатов держим выделение в границах
watch(flatItems, (list) => {
  if (activeIndex.value > list.length - 1) activeIndex.value = list.length > 0 ? list.length - 1 : 0;
});

watch(activeIndex, () => {
  void nextTick(() => {
    const selected = resultsRef.value?.querySelector<HTMLElement>('[data-selected="true"]');
    selected?.scrollIntoView?.({ block: 'nearest' });
  });
});

function isActive(index: number): boolean {
  return index === activeIndex.value;
}

function indexOfRecent(recentOrdinal: number): number {
  return recentOrdinal;
}
function indexOfHit(hitOrdinal: number): number {
  return recentItems.value.length + hitOrdinal;
}
function indexOfCompanyWiki(wikiOrdinal: number): number {
  return recentItems.value.length + hits.value.length + wikiOrdinal;
}
function indexOfHelpdeskWiki(wikiOrdinal: number): number {
  return recentItems.value.length + hits.value.length + companyWikiHits.value.length + wikiOrdinal;
}
function indexOfEvent(eventOrdinal: number): number {
  return recentItems.value.length + hits.value.length + companyWikiHits.value.length + helpdeskWikiHits.value.length + eventOrdinal;
}
function indexOfSection(sectionOrdinal: number): number {
  return recentItems.value.length + hits.value.length + companyWikiHits.value.length + helpdeskWikiHits.value.length + eventHits.value.length + sectionOrdinal;
}

/** «20 окт. 2026, 15:00» — день встречи; у встречи на весь день — без времени. */
function eventWhen(hit: EventHit): string {
  const d = new Date(hit.startAt);
  if (Number.isNaN(d.getTime())) return '';
  const day = d.toLocaleDateString(intlLocale(), { day: 'numeric', month: 'short', year: 'numeric' });
  if (hit.allDay) return day;
  return `${day}, ${d.toLocaleTimeString(intlLocale(), { hour: '2-digit', minute: '2-digit' })}`;
}

function reportBug(): void {
  emit('report-bug', query.value.trim());
}

// --- выбор / навигация ---
function selectFlat(item: FlatItem): void {
  if (item.kind === 'recent') {
    if (item.item.kind === 'wiki') emit('open-wiki', item.item.id, 'wiki');
    else emit('open-record', item.item.id, item.item.typeKey);
  } else if (item.kind === 'wiki') {
    emit('open-wiki', item.hit.id, item.hit.space ?? 'wiki');
  } else if (item.kind === 'event') {
    emit('open-event', item.hit);
  } else if (item.kind === 'hit') {
    emit('open-record', item.hit.id, item.hit.objectTypeKey);
  } else {
    item.item.run();
  }
  close();
}

function selectAt(index: number): void {
  const item = flatItems.value[index];
  if (item) selectFlat(item);
}

function close(): void {
  isOpen.value = false;
}

// --- клавиатура ---
function onKeydown(e: KeyboardEvent): void {
  const len = flatItems.value.length;
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    if (len > 0) activeIndex.value = (activeIndex.value + 1) % len;
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    if (len > 0) activeIndex.value = (activeIndex.value - 1 + len) % len;
  } else if (e.key === 'Enter') {
    if (e.target === inputRef.value) {
      e.preventDefault();
      selectAt(activeIndex.value);
    }
  } else if (e.key === 'Escape') {
    e.preventDefault();
    close();
  }
}

// --- стеклянный значок G1 по типу записи / раздела ---
function hitGlass(hit: SearchHit): GlassIconName {
  return glassIconForKey(hit.objectTypeKey, 'docs');
}
function sectionGlass(id: string): GlassIconName {
  if (id === 'special:help') return 'circle-question-mark';
  if (id.startsWith('special:')) return glassIconForKey(id.slice(8), 'overview');
  if (id.startsWith('type:')) return glassIconForKey(id.slice(5), 'tasks');
  return 'overview';
}

// --- подпись бейджа контекста: ПОЧЕМУ запись нашлась (сквозной поиск) ---
function matchedLabel(matchedIn: SearchHit['matchedIn']): string | null {
  if (matchedIn === 'fields') return tr('в полях');
  if (matchedIn === 'feed') return tr('в ленте');
  return null;
}

// --- группировка хитов по типу объекта (только визуальная) ---
// Плоская индексация для клавиатуры сохраняется по порядку хитов в hits.value:
// группы идут в порядке первого появления типа, элементы внутри — в исходном порядке.
interface HitGroup {
  key: string;
  name: string;
  glass: GlassIconName;
  entries: { hit: SearchHit; flatIndex: number }[];
}
const hitGroups = computed<HitGroup[]>(() => {
  const groups: HitGroup[] = [];
  const byKey = new Map<string, HitGroup>();
  hits.value.forEach((hit, i) => {
    let group = byKey.get(hit.objectTypeKey);
    if (!group) {
      group = { key: hit.objectTypeKey, name: hit.objectTypeName, glass: hitGlass(hit), entries: [] };
      byKey.set(hit.objectTypeKey, group);
      groups.push(group);
    }
    group.entries.push({ hit, flatIndex: indexOfHit(i) });
  });
  return groups;
});

// сброс состояния при каждом открытии + автофокус
watch(
  () => props.open,
  (open) => {
    if (open) {
      query.value = '';
      hits.value = [];
      wikiHits.value = [];
      eventHits.value = [];
      total.value = 0;
      page.value = 1;
      loading.value = false;
      loadingMore.value = false;
      activeTerm = '';
      activeIndex.value = 0;
      searchSeq++;
      void nextTick(() => inputRef.value?.focus());
    } else {
      clearDebounce();
    }
  },
);
</script>

<template>
  <DialogRoot v-model:open="isOpen">
    <DialogPortal>
      <DialogOverlay
        class="fixed inset-0 z-[var(--z-modal,60)] bg-black/45 backdrop-blur-[3px] data-[state=open]:motion-enter data-[state=closed]:motion-exit motion-safe:data-[state=open]:animate-in motion-safe:data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0"
      />
      <DialogContent
        :class="cn(
          'fixed left-1/2 top-[12vh] z-[var(--z-modal,60)] w-[92vw] max-w-xl -translate-x-1/2 overflow-hidden rounded-xl border border-border-popover bg-surface-modal p-0 text-popover-foreground shadow-2xl',
          'data-[state=open]:motion-enter data-[state=closed]:motion-exit motion-safe:data-[state=open]:animate-in motion-safe:data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95',
        )"
        @keydown="onKeydown"
      >
        <div aria-hidden="true" class="cmdk-brand-edge h-[2px] w-full" />
        <DialogTitle class="sr-only">{{ tr('Командная палитра') }}</DialogTitle>
        <DialogDescription class="sr-only">{{ tr('Поиск записей и быстрая навигация по разделам') }}</DialogDescription>

        <!-- поле ввода -->
        <div class="flex items-center gap-3 border-b border-border/80 px-4">
          <GlassIcon name="search" :size="22" />
          <input
            ref="inputRef"
            v-model="query"
            type="text"
            :aria-label="tr('Поиск по системе')"
            :placeholder="tr('Поиск по задачам, сделкам, контактам, полям и комментариям…')"
            autocomplete="off"
            spellcheck="false"
            class="h-12 w-full border-0 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
          />
          <kbd
            class="hidden items-center rounded-md border border-border bg-muted/70 px-1.5 py-0.5 text-xs font-medium text-muted-foreground sm:inline-flex"
          >Esc</kbd>
        </div>

        <!-- результаты -->
        <div ref="resultsRef" class="max-h-[60vh] overflow-y-auto p-1.5">
          <!-- группа: Недавние (только при пустом запросе, первой) -->
          <template v-if="recentItems.length">
            <div class="px-2.5 pb-1 pt-1.5 text-xs font-medium text-muted-foreground"> {{ tr('Недавние') }} </div>
            <Button
              v-for="(item, i) in recentItems"
              :key="`recent-${item.id}`"
              type="button"
              variant="ghost"
              size="sm"
              :selected="isActive(indexOfRecent(i))"
              :class="cn(
                'flex h-auto w-full items-center justify-start gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm font-normal focus-visible:focus-ring-inset motion-safe:active:translate-y-0',
                isActive(indexOfRecent(i)) ? '' : 'hover:bg-accent/60',
              )"
              @click="selectFlat({ kind: 'recent', item })"
              @mousemove="activeIndex = indexOfRecent(i)"
            >
              <GlassIcon :name="item.kind === 'wiki' ? 'wiki' : 'history'" :size="19" />
              <span class="min-w-0 flex-1 truncate font-medium">{{ item.title || tr('(без названия)') }}</span>
              <span v-if="item.typeName" class="shrink-0 text-xs text-muted-foreground">{{ item.typeName }}</span>
            </Button>
          </template>

          <!-- группа: Записи — подгруппы по типу объекта (Задачи/Сделки/Контакты/…) -->
          <template v-for="group in hitGroups" :key="`group-${group.key}`">
            <div
              class="flex items-center gap-1.5 px-2.5 pb-1 pt-2 text-xs font-medium text-muted-foreground"
            >
              <GlassIcon :name="group.glass" :size="15" />
              <span class="truncate">{{ group.name }}</span>
            </div>
            <Button
              v-for="entry in group.entries"
              :key="`hit-${entry.hit.id}`"
              type="button"
              variant="ghost"
              size="sm"
              :selected="isActive(entry.flatIndex)"
              :class="cn(
                'flex h-auto w-full items-center justify-start gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm font-normal focus-visible:focus-ring-inset motion-safe:active:translate-y-0',
                isActive(entry.flatIndex) ? '' : 'hover:bg-accent/60',
              )"
              @click="selectFlat({ kind: 'hit', hit: entry.hit })"
              @mousemove="activeIndex = entry.flatIndex"
            >
              <GlassIcon :name="group.glass" :size="19" />
              <span class="min-w-0 flex-1 truncate">
                <span class="font-medium">{{ entry.hit.title }}</span>
                <!-- Пробел в тексте, а не только отступ: иначе при копировании и для экранного диктора «Название№ 120/26» (GitLab #132). -->
                <template v-if="entry.hit.detail">{{ ' ' }}<span class="ml-0.5 text-xs text-muted-foreground">{{ entry.hit.detail }}</span></template>
                <span v-if="entry.hit.deleteRequested" class="ml-1.5 rounded border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-1 text-xs text-[var(--tone-danger-fg)]">{{ tr('на удалении') }}</span>
              </span>
              <span class="shrink-0 text-xs tabular-nums text-muted-foreground">#{{ entry.hit.id }}</span>
              <span class="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
                <span
                  v-if="matchedLabel(entry.hit.matchedIn)"
                  class="rounded border px-1.5 py-0.5 text-xs font-medium text-muted-foreground"
                >{{ matchedLabel(entry.hit.matchedIn) }}</span>
                <span
                  v-if="entry.hit.statusName"
                  class="inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5"
                >
                  <span
                    class="size-1.5 rounded-full"
                    :style="{ backgroundColor: entry.hit.statusColor ?? 'var(--muted-foreground)' }"
                  ></span>
                  {{ entry.hit.statusName }}
                </span>
              </span>
            </Button>
          </template>

          <!-- догрузка записей: показываем, только пока результатов реально больше страницы -->
          <Button
            v-if="hasMoreHits"
            type="button"
            variant="ghost"
            size="sm"
            :disabled="loadingMore"
            class="w-full justify-center text-xs font-medium text-muted-foreground hover:bg-accent/60"
            @click="loadMoreHits"
          >{{ loadingMore ? tr('Загрузка…') : tr('Показать ещё ({v0})', { v0: total - hits.length }) }}</Button>

          <!-- группа: База знаний · Компания -->
          <template v-if="companyWikiHits.length">
            <div
              class="flex items-center gap-1.5 px-2.5 pb-1 pt-2 text-xs font-medium text-muted-foreground"
              data-test="palette-kb-company-heading"
            >
              <GlassIcon name="wiki" :size="15" />
              <span>{{ tr('База знаний · Компания') }}</span>
            </div>
            <Button
              v-for="(hit, i) in companyWikiHits"
              :key="`wiki-company-${hit.id}`"
              type="button"
              variant="ghost"
              size="sm"
              :selected="isActive(indexOfCompanyWiki(i))"
              :class="cn(
                'flex h-auto w-full items-start justify-start gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm font-normal focus-visible:focus-ring-inset motion-safe:active:translate-y-0',
                isActive(indexOfCompanyWiki(i)) ? '' : 'hover:bg-accent/60',
              )"
              @click="selectFlat({ kind: 'wiki', hit })"
              @mousemove="activeIndex = indexOfCompanyWiki(i)"
            >
              <GlassIcon name="wiki" :size="19" class="mt-0.5" />
              <span class="min-w-0 flex-1">
                <span class="block truncate font-medium">
                  <Folder v-if="hit.kind === 'folder'" class="mr-1 inline size-3.5 align-[-2px] text-muted-foreground" :aria-label="tr('Папка')" />{{ hit.title }}
                </span>
                <span v-if="hit.snippet" class="block truncate text-xs text-muted-foreground">{{ hit.snippet }}</span>
              </span>
              <span
                v-if="hit.matchedIn === 'text'"
                class="shrink-0 rounded border px-1.5 py-0.5 text-xs font-medium text-muted-foreground"
              >{{ tr('в тексте') }}</span>
            </Button>
          </template>

          <!-- группа: База знаний · Поддержка (только если у пользователя есть доступ и есть совпадения) -->
          <template v-if="helpdeskWikiHits.length">
            <div
              class="flex items-center gap-1.5 px-2.5 pb-1 pt-2 text-xs font-medium text-muted-foreground"
              data-test="palette-kb-helpdesk-heading"
            >
              <GlassIcon name="wiki" :size="15" />
              <span>{{ tr('База знаний · Поддержка') }}</span>
            </div>
            <Button
              v-for="(hit, i) in helpdeskWikiHits"
              :key="`wiki-helpdesk-${hit.id}`"
              type="button"
              variant="ghost"
              size="sm"
              :selected="isActive(indexOfHelpdeskWiki(i))"
              :class="cn(
                'flex h-auto w-full items-start justify-start gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm font-normal focus-visible:focus-ring-inset motion-safe:active:translate-y-0',
                isActive(indexOfHelpdeskWiki(i)) ? '' : 'hover:bg-accent/60',
              )"
              @click="selectFlat({ kind: 'wiki', hit })"
              @mousemove="activeIndex = indexOfHelpdeskWiki(i)"
            >
              <GlassIcon name="wiki" :size="19" class="mt-0.5" />
              <span class="min-w-0 flex-1">
                <span class="block truncate font-medium">
                  <Folder v-if="hit.kind === 'folder'" class="mr-1 inline size-3.5 align-[-2px] text-muted-foreground" :aria-label="tr('Папка')" />{{ hit.title }}
                </span>
                <span v-if="hit.snippet" class="block truncate text-xs text-muted-foreground">{{ hit.snippet }}</span>
              </span>
              <span
                v-if="hit.matchedIn === 'text'"
                class="shrink-0 rounded border px-1.5 py-0.5 text-xs font-medium text-muted-foreground"
              >{{ tr('в тексте') }}</span>
            </Button>
          </template>

          <!-- группа: Встречи календаря — свои, по названию и месту (жучок №151) -->
          <template v-if="eventHits.length">
            <div
              class="flex items-center gap-1.5 px-2.5 pb-1 pt-2 text-xs font-medium text-muted-foreground"
            >
              <GlassIcon name="calendar" :size="15" />
              <span>{{ tr('Календарь') }}</span>
            </div>
            <Button
              v-for="(hit, i) in eventHits"
              :key="`event-${hit.id}`"
              type="button"
              variant="ghost"
              size="sm"
              :selected="isActive(indexOfEvent(i))"
              :class="cn(
                'flex h-auto w-full items-center justify-start gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm font-normal focus-visible:focus-ring-inset motion-safe:active:translate-y-0',
                isActive(indexOfEvent(i)) ? '' : 'hover:bg-accent/60',
              )"
              @click="selectFlat({ kind: 'event', hit })"
              @mousemove="activeIndex = indexOfEvent(i)"
            >
              <GlassIcon name="calendar" :size="19" />
              <span class="min-w-0 flex-1 truncate font-medium">{{ hit.title }}</span>
              <span class="shrink-0 text-xs tabular-nums text-muted-foreground">{{ eventWhen(hit) }}</span>
            </Button>
          </template>

          <!-- группа: Разделы -->
          <template v-if="sectionItems.length">
            <div class="px-2.5 pb-1 pt-2 text-xs font-medium text-muted-foreground"> {{ tr('Разделы') }} </div>
            <Button
              v-for="(item, i) in sectionItems"
              :key="`section-${item.id}`"
              type="button"
              variant="ghost"
              size="sm"
              :selected="isActive(indexOfSection(i))"
              :class="cn(
                'flex h-auto w-full items-center justify-start gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm font-normal focus-visible:focus-ring-inset motion-safe:active:translate-y-0 [&_svg:not(.v5b-glass-icon)]:size-3.5',
                isActive(indexOfSection(i)) ? '' : 'hover:bg-accent/60',
              )"
              @click="selectFlat({ kind: 'section', item })"
              @mousemove="activeIndex = indexOfSection(i)"
            >
              <GlassIcon :name="sectionGlass(item.id)" :size="19" />
              <span class="min-w-0 flex-1 truncate font-medium">{{ item.label }}</span>
              <ArrowRight class="size-3.5 shrink-0 text-muted-foreground/60" />
            </Button>
          </template>

          <!-- состояние загрузки / пусто -->
          <div
            v-if="loading"
            class="px-3 py-6 text-center text-sm text-muted-foreground"
          >{{ tr('Поиск…') }}</div>
          <div
            v-else-if="searchError"
            role="alert"
            class="px-3 py-6 text-center text-sm text-destructive"
          >{{ tr('Поиск не ответил:') }} {{ searchError }}{{ tr('. Повторите запрос.') }}</div>
          <div
            v-else-if="query.trim() && !flatItems.length"
            class="px-3 py-6 text-center text-sm text-muted-foreground"
          >{{ tr('Ничего не найдено') }}</div>
        </div>

        <!-- подсказка по клавишам -->
        <div
          data-test="palette-footer"
          class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border-t border-border/80 bg-muted/35 px-3 py-2 text-xs text-muted-foreground sm:px-4"
        >
          <div data-test="palette-keyboard-hints" class="hidden items-center gap-4 sm:flex">
            <span class="flex items-center gap-1">
              <kbd class="rounded border border-border bg-surface-card px-1 py-0.5 text-xs">↑</kbd>
              <kbd class="rounded border border-border bg-surface-card px-1 py-0.5 text-xs">↓</kbd>
              {{ tr('навигация') }}
            </span>
            <span class="flex items-center gap-1">
              <kbd class="inline-flex items-center rounded border border-border bg-surface-card px-1 py-0.5">
                <CornerDownLeft class="size-3" />
              </kbd> {{ tr('выбрать') }}
            </span>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            data-test="palette-report-bug"
            class="ml-auto h-6 max-w-full gap-1 rounded-md px-2 text-xs font-normal text-muted-foreground hover:bg-accent hover:text-foreground"
            :title="tr('Сообщить о проблеме: снимок экрана сделаем вместе с результатами поиска')"
            @click="reportBug"
          >
            <GlassIcon name="bug" :size="16" /> {{ tr('Сообщить о проблеме') }} </Button>
        </div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>

<style>
.cmdk-brand-edge {
  background: var(--v5b-gradient);
  opacity: 0.85;
}
html.dark .cmdk-brand-edge {
  opacity: 0.9;
}
html.hc .cmdk-brand-edge {
  background: var(--foreground);
  opacity: 1;
}
</style>
