<script setup lang="ts">
// Блок «Нужно обновить документацию» в карточке задачи (GitLab #434):
// переключение, привязка страниц вики, отметка «Обновлено» и мягкий баннер.
import { computed, ref, watch } from 'vue';
import { api, type DocToUpdateInput, type DocToUpdateItem, type TaskDocsReminderResult } from '../api';
import { kbApi, type WikiSearchHit } from '../api/kb';
import { hashUrl } from '../records/record-link';
import {
  AlertTriangle, BookOpen, Lock, Plus, Trash2,
} from '@/components/icons';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { toast } from '@/components/ui/sonner';
import DevTag from './DevTag.vue';
import { t } from '@/i18n';

const props = defineProps<{
  recordId: number;
  isClosed?: boolean;
  mayEdit?: boolean;
}>();

const emit = defineEmits<{
  (e: 'loaded', result: TaskDocsReminderResult | null): void;
}>();

const data = ref<TaskDocsReminderResult | null>(null);
const loading = ref(false);
const saving = ref(false);
const expanded = ref(false);

const searchQuery = ref('');
const searchHits = ref<WikiSearchHit[]>([]);
const searching = ref(false);
let searchTimer: ReturnType<typeof setTimeout> | null = null;
let loadSeq = 0;

const canEditDocs = computed(() => props.mayEdit !== false && data.value?.canEdit !== false);
const items = computed<DocToUpdateItem[]>(() => data.value?.docsToUpdate ?? []);
const needsDocs = computed(() => expanded.value || items.value.length > 0);
const pendingCount = computed(() => data.value?.pendingCount ?? 0);

function wikiLink(pageId: number): string {
  return hashUrl(`view=dev&wiki=${pageId}`);
}

async function load(): Promise<void> {
  if (!api.devDocsReminder?.get) {
    data.value = null;
    emit('loaded', null);
    return;
  }
  const seq = ++loadSeq;
  loading.value = true;
  try {
    const res = await api.devDocsReminder.get(props.recordId);
    if (seq !== loadSeq) return;
    data.value = res;
    expanded.value = res.docsToUpdate.length > 0;
    emit('loaded', res);
  } catch {
    if (seq === loadSeq) {
      data.value = null;
      emit('loaded', null);
    }
  } finally {
    if (seq === loadSeq) loading.value = false;
  }
}

watch(() => props.recordId, () => {
  searchQuery.value = '';
  searchHits.value = [];
  expanded.value = false;
  void load();
}, { immediate: true });

function toInputs(list: readonly DocToUpdateItem[]): DocToUpdateInput[] {
  return list
    .filter((item) => item.wikiVisible !== false)
    .map((item) => ({
      wikiPageId: item.wikiPageId,
      title: item.title,
      updated: item.updated,
    }));
}

async function persist(next: DocToUpdateInput[], okText?: string): Promise<void> {
  if (!api.devDocsReminder?.save || saving.value) return;
  saving.value = true;
  try {
    const res = await api.devDocsReminder.save(props.recordId, next);
    data.value = res;
    if (res.docsToUpdate.length === 0) expanded.value = false;
    emit('loaded', res);
    if (okText) toast.success(okText);
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось сохранить напоминание о документации'));
  } finally {
    saving.value = false;
  }
}

async function toggleNeedsDocs(checked: boolean | 'indeterminate'): Promise<void> {
  const on = checked === true;
  if (on) {
    expanded.value = true;
    return;
  }
  if (items.value.length === 0) {
    expanded.value = false;
    return;
  }
  await persist([], t('Напоминание о документации снято'));
}

async function toggleUpdated(item: DocToUpdateItem, checked: boolean | 'indeterminate'): Promise<void> {
  if (item.wikiVisible === false) return;
  const next = toInputs(
    items.value.map((d) => (d.id === item.id ? { ...d, updated: checked === true } : d)),
  );
  await persist(next);
}

async function removeItem(item: DocToUpdateItem): Promise<void> {
  if (item.wikiVisible === false) return;
  const next = toInputs(items.value.filter((d) => d.id !== item.id));
  await persist(next);
}

function onWikiSearchInput(): void {
  if (searchTimer != null) clearTimeout(searchTimer);
  const q = searchQuery.value.trim();
  if (q.length < 2 || typeof kbApi.searchWiki !== 'function') {
    searchHits.value = [];
    searching.value = false;
    return;
  }
  searching.value = true;
  searchTimer = setTimeout(async () => {
    try {
      const hits = await kbApi.searchWiki(q, 'wiki');
      const linkedIds = new Set(items.value.map((d) => d.wikiPageId).filter((id): id is number => id != null));
      searchHits.value = hits.filter((h) => h.kind === 'page' && !linkedIds.has(h.id)).slice(0, 6);
    } catch {
      searchHits.value = [];
    } finally {
      searching.value = false;
    }
  }, 200);
}

async function addWikiPage(hit: WikiSearchHit): Promise<void> {
  const next: DocToUpdateInput[] = [
    ...toInputs(items.value),
    { wikiPageId: hit.id, title: hit.title, updated: false },
  ];
  searchQuery.value = '';
  searchHits.value = [];
  await persist(next, t('Добавлена страница «{v0}»', { v0: hit.title }));
}

async function addCustomDoc(): Promise<void> {
  const title = searchQuery.value.trim();
  if (!title) return;
  const next: DocToUpdateInput[] = [
    ...toInputs(items.value),
    { wikiPageId: null, title, updated: false },
  ];
  searchQuery.value = '';
  searchHits.value = [];
  await persist(next, t('Пункт документации добавлен'));
}
</script>

<template>
  <section
    v-if="data || loading"
    class="border-b border-border py-3 text-sm"
    :aria-label="t('Обновление документации')"
    data-test="task-docs-reminder-box"
  >
    <div class="flex flex-wrap items-center gap-2">
      <BookOpen class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <label class="inline-flex min-h-6 cursor-pointer items-center gap-2 font-medium">
        <Checkbox
          :model-value="needsDocs"
          :disabled="!canEditDocs || saving"
          :aria-label="t('Нужно обновить документацию')"
          data-test="docs-reminder-toggle"
          @update:model-value="toggleNeedsDocs"
        />
        <span>{{ t('Нужно обновить документацию') }}</span>
      </label>
      <DevTag v-if="pendingCount > 0" small tone="warning" data-test="docs-pending-count"> {{ t('Осталось:') }} {{ pendingCount }}
      </DevTag>
      <DevTag v-else-if="items.length > 0" small tone="success" data-test="docs-done-badge"> {{ t('Обновлено') }} </DevTag>
    </div>

    <!-- Мягкое неблокирующее напоминание, если задача закрыта с необновлённой документацией -->
    <div
      v-if="isClosed && pendingCount > 0"
      role="status"
      data-test="docs-reminder-pending-banner"
      class="mt-2 flex items-start gap-2 rounded-md border border-status-warning-border bg-status-warning-bg px-2.5 py-2 text-xs text-status-warning-fg"
    >
      <AlertTriangle class="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
      <span class="min-w-0 flex-1"> {{ t('Задача закрыта, но ещё не отмечено обновление документации (') }}{{ pendingCount }}).
      </span>
    </div>

    <div v-if="needsDocs" class="mt-2 space-y-2 text-xs">
      <ul v-if="items.length" class="space-y-1.5" data-test="docs-reminder-list">
        <li
          v-for="item in items"
          :key="item.id"
          class="flex items-center gap-2 rounded-md border border-border/80 bg-muted/20 px-2 py-1"
          :data-test="`docs-reminder-item-${item.id}`"
        >
          <Checkbox
            :model-value="item.updated"
            :disabled="!canEditDocs || saving || !item.wikiVisible"
            :aria-label="t('Отметить «{v0}» как обновлённую', { v0: item.title })"
            @update:model-value="(v) => toggleUpdated(item, v)"
          />
          <span
            v-if="!item.wikiVisible"
            class="inline-flex min-w-0 flex-1 items-center gap-1 truncate text-muted-foreground"
          >
            <Lock class="size-3 shrink-0" aria-hidden="true" />
            <span class="truncate">{{ item.title }}</span>
          </span>
          <a
            v-else-if="item.wikiPageId != null"
            :href="wikiLink(item.wikiPageId)"
            class="min-w-0 flex-1 truncate font-medium text-primary underline-offset-2 hover:underline"
            :class="item.updated ? 'line-through opacity-75' : ''"
          >
            {{ item.title }}
          </a>
          <span
            v-else
            class="min-w-0 flex-1 truncate"
            :class="item.updated ? 'text-muted-foreground line-through' : 'text-foreground'"
          >
            {{ item.title }}
          </span>
          <DevTag v-if="item.updated" small tone="success" class="shrink-0">{{ t('Обновлено') }}</DevTag>
          <Button
            v-if="canEditDocs"
            type="button"
            variant="ghost"
            size="icon-xs"
            class="size-6 shrink-0 rounded text-muted-foreground hover:bg-[var(--v5b-destructive-soft-bg)] hover:text-[var(--v5b-destructive-soft-fg)] [&_svg:not(.v5b-glass-icon)]:size-3.5"
            :aria-label="t('Убрать «{v0}»', { v0: item.title })"
            :title="!item.wikiVisible ? t('Нет доступа к странице вики') : undefined"
            :disabled="saving || !item.wikiVisible"
            @click="removeItem(item)"
          >
            <Trash2 class="size-3.5" aria-hidden="true" />
          </Button>
        </li>
      </ul>

      <div v-if="canEditDocs" class="space-y-1">
        <div class="flex items-center gap-1.5">
          <Input
            v-model="searchQuery"
            type="text"
            class="h-8 flex-1 text-xs"
            :placeholder="t('Найти страницу вики или указать раздел…')"
            :aria-label="t('Поиск страницы вики для обновления')"
            data-test="docs-reminder-input"
            @input="onWikiSearchInput"
            @keydown.enter.prevent="addCustomDoc"
          />
          <Button
            type="button"
            size="sm"
            variant="outline"
            class="h-8 shrink-0 text-xs [&_svg:not(.v5b-glass-icon)]:size-3.5"
            :disabled="!searchQuery.trim() || saving"
            data-test="docs-reminder-add-btn"
            @click="addCustomDoc"
          >
            <Plus class="size-3.5" aria-hidden="true" /> {{ t('Добавить') }} </Button>
        </div>
        <p v-if="searching" class="text-xs text-muted-foreground">{{ t('Ищем страницы вики…') }}</p>
        <ul v-else-if="searchHits.length" class="max-h-36 overflow-y-auto rounded-md border border-border bg-popover p-1 shadow-sm">
          <li v-for="hit in searchHits" :key="hit.id">
            <Button
              type="button"
              variant="ghost"
              size="xs"
              class="h-auto min-h-7 w-full justify-start gap-2 rounded px-2 py-1 text-left font-normal hover:bg-muted motion-safe:active:translate-y-0 focus-visible:focus-ring-inset [&_svg:not(.v5b-glass-icon)]:size-3.5"
              :disabled="saving"
              @click="addWikiPage(hit)"
            >
              <BookOpen class="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span class="min-w-0 flex-1 truncate font-medium">{{ hit.title }}</span>
              <span class="shrink-0 text-xs text-muted-foreground">{{ t('вики') }}</span>
            </Button>
          </li>
        </ul>
      </div>
    </div>
  </section>
</template>
