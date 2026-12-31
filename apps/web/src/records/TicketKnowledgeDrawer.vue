<script setup lang="ts">
/**
 * Встроенная боковая панель «База знаний» для карточки обращения (TEAM-005, GitLab #308).
 *
 * Автоматически подсказывает статьи пространства `helpdesk` по теме обращения
 * и последнему сообщению клиента через FTS, позволяет вставить в черновик ответа
 * ссылку или цитату (без автоотправки) и запросить недостающую статью.
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { api } from '../api';
import type { HelpdeskKnowledgeHit, WikiPage, WikiPageMeta } from '../api/boards';
import { kbApi, type KbTicketEventAction, type TicketKbSuggestion } from '../api/kb';
import { htmlToPlain } from '../mail/rich-text';
import { hashUrl } from './record-link';
import {
  ArrowLeft, BookOpen, Link2, Loader2, MessageSquarePlus, Quote, Search, Sparkles, X,
} from '@/components/icons';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import { Input } from '@/components/ui/input';
import { toast } from '@/components/ui/sonner';
import { t } from '@/i18n';

const props = withDefaults(defineProps<{
  ticketId?: number | null;
  ticketTitle?: string | null;
  lastClientMessage?: string | null;
}>(), {
  ticketId: null,
  ticketTitle: null,
  lastClientMessage: null,
});

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'insert', payload: { id: number; title: string; text: string; mode: 'link' | 'quote' }): void;
}>();

const query = ref('');
const allPages = ref<WikiPageMeta[]>([]);
const listLoading = ref(false);
const listError = ref('');

const suggestions = ref<TicketKbSuggestion[]>([]);
const suggestionsLoading = ref(false);
let suggestionsSeq = 0;

const hits = ref<HelpdeskKnowledgeHit[]>([]);
const searchLoading = ref(false);
const searchError = ref('');
let searchSeq = 0;
let searchTimer: ReturnType<typeof setTimeout> | null = null;

const preview = ref<{ id: number; title: string; text: string } | null>(null);
const previewLoading = ref(false);
const previewError = ref('');
let previewSeq = 0;

const insertingKey = ref<string | null>(null);

// Запрос отсутствующей статьи («Статьи нет — запросить»).
const requestOpen = ref(false);
const requestTopic = ref('');
const requestDetails = ref('');
const requestBusy = ref(false);
const requestError = ref('');

function extractPlainText(page: WikiPage): string {
  return page.blocks
    .filter((b): b is { type: 'text'; html: string } => b.type === 'text')
    .map((b) => htmlToPlain(b.html))
    .filter(Boolean)
    .join('\n\n')
    .trim();
}

function logEventSafe(pageId: number, action: KbTicketEventAction): void {
  if (props.ticketId == null || typeof kbApi?.logTicketEvent !== 'function') return;
  void kbApi.logTicketEvent({ ticketId: props.ticketId, pageId, action }).catch(() => {});
}

async function loadSuggestions(): Promise<void> {
  const seq = ++suggestionsSeq;
  const targetTicketId = props.ticketId;
  if (targetTicketId == null || typeof kbApi?.ticketSuggestions !== 'function') {
    suggestions.value = [];
    suggestionsLoading.value = false;
    return;
  }
  suggestionsLoading.value = true;
  try {
    const res = await kbApi.ticketSuggestions(targetTicketId, 5);
    if (seq !== suggestionsSeq || props.ticketId !== targetTicketId) return;
    suggestions.value = res?.items ?? [];
  } catch {
    if (seq === suggestionsSeq && props.ticketId === targetTicketId) suggestions.value = [];
  } finally {
    if (seq === suggestionsSeq && props.ticketId === targetTicketId) suggestionsLoading.value = false;
  }
}

async function loadInitialPages(): Promise<void> {
  listLoading.value = true;
  listError.value = '';
  try {
    const pages = await api.boards.wikiPages('helpdesk');
    allPages.value = pages.filter((p) => p.kind === 'page' && !p.archivedAt);
  } catch (e) {
    listError.value = e instanceof Error ? e.message : t('Не удалось загрузить базу знаний');
  } finally {
    listLoading.value = false;
  }
}

async function runSearch(term: string): Promise<void> {
  const seq = ++searchSeq;
  const targetTicketId = props.ticketId;
  const trimmed = term.trim();
  if (trimmed.length < 2) {
    hits.value = [];
    searchLoading.value = false;
    searchError.value = '';
    return;
  }
  searchLoading.value = true;
  searchError.value = '';
  try {
    const found = targetTicketId != null
      ? await api.helpdeskKnowledge.search(trimmed, { source: 'ticket_drawer', ticketId: targetTicketId })
      : await api.helpdeskKnowledge.search(trimmed);
    if (seq !== searchSeq || props.ticketId !== targetTicketId) return;
    hits.value = found.filter((item) => item.kind === 'page');
  } catch (e) {
    if (seq !== searchSeq || props.ticketId !== targetTicketId) return;
    searchError.value = e instanceof Error ? e.message : t('Не удалось выполнить поиск по базе знаний');
  } finally {
    if (seq === searchSeq && props.ticketId === targetTicketId) searchLoading.value = false;
  }
}

watch(query, (val) => {
  if (searchTimer) clearTimeout(searchTimer);
  const trimmed = val.trim();
  if (trimmed.length < 2) {
    searchSeq++;
    hits.value = [];
    searchLoading.value = false;
    searchError.value = '';
    return;
  }
  searchTimer = setTimeout(() => {
    searchTimer = null;
    void runSearch(trimmed);
  }, 200);
});

watch(
  () => [props.ticketId, props.ticketTitle, props.lastClientMessage] as const,
  ([ticketId], prev) => {
    const switchedTicket = ticketId !== prev?.[0];
    previewSeq++;
    preview.value = null;
    previewLoading.value = false;
    previewError.value = '';
    requestOpen.value = false;
    requestError.value = '';
    if (switchedTicket) {
      if (searchTimer) { clearTimeout(searchTimer); searchTimer = null; }
      searchSeq++;
      query.value = '';
      hits.value = [];
      searchLoading.value = false;
      searchError.value = '';
      requestTopic.value = '';
      requestDetails.value = '';
      insertingKey.value = null;
    }
    if (ticketId != null) void loadSuggestions();
    else {
      suggestionsSeq++;
      suggestions.value = [];
      suggestionsLoading.value = false;
    }
  },
);

const MATCHED_IN_LABELS: Readonly<Record<string, string>> = {
  title: t('Совпадение в заголовке'),
  text: t('Совпадение в тексте'),
  body: t('Совпадение в тексте'),
  content: t('Совпадение в тексте'),
  tags: t('Совпадение в тегах'),
};

function formatMatchedIn(raw: string | null | undefined): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  return MATCHED_IN_LABELS[trimmed.toLowerCase()] ?? trimmed;
}

const isSearching = computed(() => query.value.trim().length >= 2);

const suggestedIds = computed(() => new Set(suggestions.value.map((s) => s.id)));

interface DrawerArticleItem {
  id: number;
  title: string;
  hint?: string;
  snippet?: string | null;
}

const suggestedItems = computed<DrawerArticleItem[]>(() =>
  suggestions.value.map((s) => ({
    id: s.id,
    title: s.title,
    hint: formatMatchedIn(s.matchedIn),
    snippet: s.snippet,
  })),
);

const visibleItems = computed<DrawerArticleItem[]>(() => {
  if (isSearching.value) {
    return hits.value.map((h) => ({
      id: h.id,
      title: h.title,
      hint: formatMatchedIn(h.matchedIn),
      snippet: (h as { snippet?: string | null }).snippet ?? null,
    }));
  }
  return allPages.value
    .filter((p) => !suggestedIds.value.has(p.id))
    .slice(0, 30)
    .map((p) => ({ id: p.id, title: p.title }));
});

async function openPreview(id: number, title: string): Promise<void> {
  const seq = ++previewSeq;
  const targetTicketId = props.ticketId;
  previewLoading.value = true;
  previewError.value = '';
  preview.value = { id, title, text: '' };
  logEventSafe(id, 'open');
  try {
    const page = await api.boards.wikiPage(id, 'helpdesk');
    if (seq !== previewSeq || props.ticketId !== targetTicketId) return;
    preview.value = { id: page.id, title: page.title, text: extractPlainText(page) };
  } catch (e) {
    if (seq !== previewSeq || props.ticketId !== targetTicketId) return;
    previewError.value = e instanceof Error ? e.message : t('Не удалось открыть статью');
  } finally {
    if (seq === previewSeq && props.ticketId === targetTicketId) previewLoading.value = false;
  }
}

function insertLink(id: number, title: string): void {
  const url = hashUrl(`view=knowledge&space=helpdesk&article=${id}`);
  logEventSafe(id, 'insert_link');
  emit('insert', { id, title, text: url, mode: 'link' });
}

async function insertQuote(id: number, _title: string): Promise<void> {
  if (preview.value && preview.value.id === id && !previewLoading.value && !previewError.value) {
    logEventSafe(id, 'insert_quote');
    emit('insert', { id, title: preview.value.title, text: preview.value.text, mode: 'quote' });
    return;
  }
  const key = `quote:${id}`;
  if (insertingKey.value !== null) return;
  const targetTicketId = props.ticketId;
  insertingKey.value = key;
  try {
    const page = await api.boards.wikiPage(id, 'helpdesk');
    if (props.ticketId !== targetTicketId) return;
    logEventSafe(id, 'insert_quote');
    emit('insert', { id: page.id, title: page.title, text: extractPlainText(page), mode: 'quote' });
  } catch (e) {
    if (props.ticketId === targetTicketId) {
      toast.error(e instanceof Error ? e.message : t('Не удалось загрузить текст статьи'));
    }
  } finally {
    if (insertingKey.value === key) insertingKey.value = null;
  }
}

function openRequestForm(): void {
  requestError.value = '';
  if (!requestTopic.value.trim()) {
    requestTopic.value = query.value.trim() || props.ticketTitle?.trim() || '';
  }
  if (!requestDetails.value.trim() && props.lastClientMessage?.trim()) {
    requestDetails.value = props.lastClientMessage.trim().slice(0, 400);
  }
  requestOpen.value = true;
}

async function submitArticleRequest(): Promise<void> {
  const topic = requestTopic.value.trim();
  if (topic.length < 3) {
    requestError.value = t('Укажите тему статьи (от 3 символов)');
    return;
  }
  if (requestBusy.value || typeof kbApi?.createArticleRequest !== 'function') return;
  const targetTicketId = props.ticketId;
  requestBusy.value = true;
  requestError.value = '';
  try {
    await kbApi.createArticleRequest({
      topic,
      details: requestDetails.value.trim(),
      ticketId: targetTicketId ?? null,
      space: 'helpdesk',
    });
    if (props.ticketId !== targetTicketId) return;
    toast.success(t('Запрос на статью отправлен редакторам базы знаний'));
    requestOpen.value = false;
    requestTopic.value = '';
    requestDetails.value = '';
  } catch (e) {
    if (props.ticketId === targetTicketId) {
      requestError.value = e instanceof Error ? e.message : t('Не удалось отправить запрос на статью');
    }
  } finally {
    requestBusy.value = false;
  }
}

onMounted(() => {
  void loadInitialPages();
  if (props.ticketId != null) void loadSuggestions();
});
onBeforeUnmount(() => {
  if (searchTimer) clearTimeout(searchTimer);
  searchSeq++;
  previewSeq++;
  suggestionsSeq++;
});
</script>

<template>
  <aside
    class="flex min-h-0 w-full shrink-0 flex-col border-t border-border bg-card max-md:max-h-[45%] md:absolute md:inset-y-0 md:right-0 md:z-[var(--z-sticky-corner)] md:w-[320px] md:border-l md:border-t-0 md:shadow-xl xl:w-[340px] 2xl:static 2xl:z-auto 2xl:shadow-none"
    role="complementary"
    :aria-label="t('База знаний')"
    data-test="ticket-kb-drawer"
  >
    <header class="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-2">
      <div class="flex min-w-0 items-center gap-1.5">
        <BookOpen class="size-4 shrink-0 text-primary" aria-hidden="true" />
        <h3 class="truncate text-sm font-semibold text-foreground">{{ t('Статьи поддержки') }}</h3>
      </div>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        class="shrink-0 text-muted-foreground hover:text-foreground"
        :aria-label="t('Закрыть базу знаний')"
        :title="t('Закрыть базу знаний')"
        data-test="ticket-kb-close"
        @click="emit('close')"
      >
        <X class="size-4" aria-hidden="true" />
      </Button>
    </header>

    <div class="shrink-0 border-b border-border px-3 py-2">
      <div class="relative">
        <Search class="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <Input
          v-model="query"
          type="search"
          class="h-8 pl-8 text-xs"
          :placeholder="t('Поиск статей базы знаний…')"
          :aria-label="t('Поиск по базе знаний')"
          data-test="ticket-kb-search"
        />
      </div>
    </div>

    <!-- Предпросмотр выбранной статьи -->
    <div v-if="preview" class="flex min-h-0 flex-1 flex-col overflow-hidden" data-test="ticket-kb-preview">
      <div class="flex shrink-0 flex-wrap items-center justify-between gap-1.5 border-b border-border/70 bg-muted/30 px-3 py-1.5">
        <Button
          type="button"
          variant="ghost"
          size="xs"
          class="gap-1 px-1.5 text-xs font-normal text-muted-foreground hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5"
          @click="preview = null; previewError = ''"
        >
          <ArrowLeft class="size-3.5" aria-hidden="true" /> {{ t('К списку') }} </Button>
        <ButtonGroup :attached="false" :aria-label="t('Вставить из статьи')" class="gap-1">
          <Button
            type="button"
            variant="outline"
            size="xs"
            class="px-2 [&_svg:not(.v5b-glass-icon)]:size-3.5"
            :disabled="previewLoading || !!previewError"
            data-test="ticket-kb-preview-insert-link"
            @click="insertLink(preview.id, preview.title)"
          >
            <Link2 class="size-3.5" aria-hidden="true" /> {{ t('Ссылку') }} </Button>
          <Button
            type="button"
            variant="default"
            size="xs"
            class="px-2 [&_svg:not(.v5b-glass-icon)]:size-3.5"
            :disabled="previewLoading || !!previewError"
            data-test="ticket-kb-preview-insert-quote"
            @click="insertQuote(preview.id, preview.title)"
          >
            <Quote class="size-3.5" aria-hidden="true" /> {{ t('Цитату') }} </Button>
        </ButtonGroup>
      </div>
      <div class="min-h-0 flex-1 overflow-y-auto px-3 py-3 text-xs">
        <h4 class="text-sm font-semibold text-foreground">{{ preview.title }}</h4>
        <p v-if="previewLoading" role="status" class="mt-3 flex items-center gap-1.5 text-muted-foreground">
          <Loader2 class="size-3.5 animate-spin" aria-hidden="true" /> {{ t('Загружаем статью…') }} </p>
        <p v-else-if="previewError" role="alert" class="mt-3 text-destructive">{{ previewError }}</p>
        <p v-else-if="preview.text" class="mt-2 whitespace-pre-wrap leading-relaxed text-foreground/90">{{ preview.text }}</p>
        <p v-else class="mt-2 text-muted-foreground">{{ t('В статье пока нет текстового содержимого.') }}</p>
      </div>
    </div>

    <!-- Список статей / автоподсказки / результаты поиска -->
    <div v-else class="min-h-0 flex-1 space-y-3 overflow-y-auto p-2">
      <!-- Автоподсказки по теме и последнему сообщению клиента -->
      <section v-if="!isSearching && (suggestionsLoading || suggestedItems.length)" class="space-y-1.5" data-test="ticket-kb-suggestions">
        <div class="flex items-center gap-1.5 px-1 text-xs font-semibold text-foreground">
          <Sparkles class="size-3.5 shrink-0 text-primary" aria-hidden="true" />
          <span>{{ t('Подходит к обращению') }}</span>
        </div>
        <div v-if="suggestionsLoading" role="status" class="flex items-center gap-2 px-2 py-2 text-xs text-muted-foreground">
          <Loader2 class="size-3.5 animate-spin" aria-hidden="true" /> {{ t('Подбираем статьи…') }} </div>
        <ul v-else class="space-y-1.5">
          <li
            v-for="item in suggestedItems"
            :key="`sug-${item.id}`"
            class="rounded-md border border-primary/30 bg-primary/5 p-2 transition-colors hover:border-primary/50"
          >
            <Button
              type="button"
              variant="ghost"
              size="xs"
              class="h-auto min-h-6 w-full justify-start whitespace-normal px-0 py-0.5 text-left text-xs font-medium text-foreground hover:bg-transparent hover:text-primary active:bg-transparent motion-safe:active:translate-y-0"
              @click="openPreview(item.id, item.title)"
            >
              {{ item.title }}
            </Button>
            <p v-if="item.snippet" class="mt-1 line-clamp-2 text-xs text-muted-foreground">{{ item.snippet }}</p>
            <p v-else-if="item.hint" class="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{{ item.hint }}</p>
            <div class="mt-2 flex flex-wrap items-center gap-1.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                class="h-7 px-2 text-xs"
                :data-test="`ticket-kb-insert-link-${item.id}`"
                @click="insertLink(item.id, item.title)"
              >
                <Link2 class="size-3" aria-hidden="true" /> {{ t('Вставить ссылку') }} </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                class="h-7 px-2 text-xs"
                :disabled="insertingKey !== null"
                :data-test="`ticket-kb-insert-quote-${item.id}`"
                @click="insertQuote(item.id, item.title)"
              >
                <Loader2 v-if="insertingKey === `quote:${item.id}`" class="size-3 animate-spin" aria-hidden="true" />
                <Quote v-else class="size-3" aria-hidden="true" /> {{ t('Вставить цитату') }} </Button>
            </div>
          </li>
        </ul>
      </section>

      <div v-if="searchLoading || (!isSearching && listLoading)" role="status" class="flex items-center gap-2 px-2 py-4 text-xs text-muted-foreground">
        <Loader2 class="size-3.5 animate-spin" aria-hidden="true" /> {{ isSearching ? t('Ищем статьи…') : t('Загружаем статьи…') }}
      </div>
      <Banner v-else-if="isSearching && searchError" tone="danger" class="p-2.5 text-xs">
        {{ searchError }}
        <template #actions>
          <Button type="button" variant="outline" size="xs" @click="runSearch(query)">{{ t('Повторить') }}</Button>
        </template>
      </Banner>
      <Banner v-else-if="!isSearching && listError" tone="danger" class="p-2.5 text-xs">
        {{ listError }}
        <template #actions>
          <Button type="button" variant="outline" size="xs" @click="loadInitialPages">{{ t('Повторить') }}</Button>
        </template>
      </Banner>
      <div v-else-if="!visibleItems.length && !suggestedItems.length" class="space-y-2 px-2 py-6 text-center text-xs text-muted-foreground">
        <p>{{ isSearching ? t('По вашему запросу статей не найдено.') : t('В базе знаний пока нет статей.') }}</p>
        <Button
          v-if="!requestOpen"
          type="button"
          variant="outline"
          size="sm"
          class="h-7 text-xs"
          data-test="ticket-kb-empty-request"
          @click="openRequestForm"
        >
          <MessageSquarePlus class="size-3.5" aria-hidden="true" /> {{ t('Статьи нет — запросить') }} </Button>
      </div>
      <template v-else-if="visibleItems.length">
        <p v-if="!isSearching && suggestedItems.length" class="px-1 text-xs font-medium text-muted-foreground">{{ t('Все статьи поддержки') }}</p>
        <ul class="space-y-1.5" data-test="ticket-kb-list">
          <li
            v-for="item in visibleItems"
            :key="item.id"
            class="rounded-md border border-border/80 bg-background p-2 transition-colors hover:border-primary/40"
          >
            <Button
              type="button"
              variant="ghost"
              size="xs"
              class="h-auto min-h-6 w-full justify-start whitespace-normal px-0 py-1 text-left text-xs font-medium text-foreground hover:bg-transparent hover:text-primary active:bg-transparent motion-safe:active:translate-y-0"
              @click="openPreview(item.id, item.title)"
            >
              {{ item.title }}
            </Button>
            <p v-if="item.snippet" class="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{{ item.snippet }}</p>
            <p v-else-if="item.hint" class="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{{ item.hint }}</p>
            <div class="mt-2 flex flex-wrap items-center gap-1.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                class="h-7 px-2 text-xs"
                :data-test="`ticket-kb-insert-link-${item.id}`"
                @click="insertLink(item.id, item.title)"
              >
                <Link2 class="size-3" aria-hidden="true" /> {{ t('Вставить ссылку') }} </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                class="h-7 px-2 text-xs"
                :disabled="insertingKey !== null"
                :data-test="`ticket-kb-insert-quote-${item.id}`"
                @click="insertQuote(item.id, item.title)"
              >
                <Loader2 v-if="insertingKey === `quote:${item.id}`" class="size-3 animate-spin" aria-hidden="true" />
                <Quote v-else class="size-3" aria-hidden="true" /> {{ t('Вставить цитату') }} </Button>
            </div>
          </li>
        </ul>
      </template>
    </div>

    <!-- Подвал: запрос отсутствующей статьи («Статьи нет — запросить») -->
    <footer class="shrink-0 border-t border-border bg-muted/20 p-2.5">
      <form v-if="requestOpen" class="space-y-2" data-test="ticket-kb-request-form" @submit.prevent="submitArticleRequest">
        <p class="text-xs font-medium text-foreground">{{ t('Запросить новую статью') }}</p>
        <Input
          v-model="requestTopic"
          type="text"
          class="h-8 text-xs"
          :placeholder="t('Тема статьи…')"
          :aria-label="t('Тема новой статьи')"
          data-test="ticket-kb-request-topic"
          :disabled="requestBusy"
        />
        <textarea
          v-model="requestDetails"
          rows="2"
          class="w-full resize-none rounded-md border border-input bg-background px-2.5 py-1.5 text-xs text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
          :placeholder="t('Что нужно описать в статье (необязательно)…')"
          :aria-label="t('Подробности запроса статьи')"
          data-test="ticket-kb-request-details"
          :disabled="requestBusy"
        ></textarea>
        <p v-if="requestError" role="alert" class="text-xs text-destructive">{{ requestError }}</p>
        <div class="flex items-center justify-end gap-1.5">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            class="h-7 text-xs"
            :disabled="requestBusy"
            @click="requestOpen = false; requestError = ''"
          > {{ t('Отмена') }} </Button>
          <Button
            type="submit"
            variant="default"
            size="xs"
            :disabled="requestBusy || requestTopic.trim().length < 3"
            data-test="ticket-kb-request-submit"
          >
            <Loader2 v-if="requestBusy" class="size-3 animate-spin" aria-hidden="true" /> {{ t('Отправить') }} </Button>
        </div>
      </form>
      <Button
        v-else
        type="button"
        variant="ghost"
        size="sm"
        class="h-8 w-full justify-start gap-1.5 text-xs text-muted-foreground hover:text-foreground"
        data-test="ticket-kb-request-toggle"
        @click="openRequestForm"
      >
        <MessageSquarePlus class="size-3.5 shrink-0" aria-hidden="true" /> {{ t('Статьи нет — запросить') }} </Button>
    </footer>
  </aside>
</template>
