<script setup lang="ts">
// История версий страницы вики и восстановление прежних версий (GitLab #323).
// Список читает тот, кто видит страницу; восстанавливает тот, кто вправе её править.
import { ref, watch } from 'vue';
import { formatDate as formatDateRu } from '@/lib/format';
import { api, type WikiPage, type WikiPageRevision } from '../api';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { toast } from '@/components/ui/sonner';
import { History, RotateCcw } from '@/components/icons';
import { t } from '@/i18n';

const props = defineProps<{
  open: boolean;
  pageId: number | null;
  pageTitle: string;
  canEdit: boolean;
}>();
const emit = defineEmits<{
  (e: 'update:open', value: boolean): void;
  (e: 'restored', page: WikiPage): void;
}>();

const revisions = ref<WikiPageRevision[]>([]);
const loading = ref(false);
const loadError = ref<string | null>(null);
const restoringId = ref<number | null>(null);
const expandedId = ref<number | null>(null);

function formatDate(iso: string): string {
  return formatDateRu(iso, { monthStyle: 'short', withTime: true });
}

/** Безопасный текстовый фрагмент из HTML-содержимого ревизии без сырой разметки. */
function plainTextOf(html: string): string {
  if (!html) return '';
  if (typeof DOMParser !== 'undefined') {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    return (doc.body.textContent ?? '').replace(/\s+/g, ' ').trim();
  }
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

function snippetOf(html: string): string {
  const text = plainTextOf(html);
  if (!text) return t('Пустой текст');
  return text.length > 180 ? `${text.slice(0, 180)}…` : text;
}

async function load(id: number): Promise<void> {
  loading.value = true;
  loadError.value = null;
  expandedId.value = null;
  try {
    const list = await api.boards.wikiRevisions(id);
    if (props.pageId !== id) return;
    revisions.value = list;
  } catch (e) {
    if (props.pageId !== id) return;
    loadError.value = e instanceof Error ? e.message : t('Не удалось загрузить историю версий');
  } finally {
    if (props.pageId === id) loading.value = false;
  }
}

watch(
  () => [props.open, props.pageId] as const,
  ([open, id]) => { if (open && id != null) void load(id); },
  { immediate: true },
);

async function restore(rev: WikiPageRevision): Promise<void> {
  if (props.pageId == null || !props.canEdit || restoringId.value != null) return;
  restoringId.value = rev.id;
  try {
    const restored = await api.boards.restoreWikiRevision(props.pageId, rev.id);
    toast.success(t('Версия восстановлена'));
    emit('restored', restored);
    emit('update:open', false);
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось восстановить версию'));
  } finally {
    restoringId.value = null;
  }
}
</script>

<template>
  <Dialog :open="open" @update:open="emit('update:open', $event)">
    <DialogContent class="max-w-xl">
      <DialogHeader>
        <DialogTitle class="flex items-center gap-2">
          <History class="size-4 text-muted-foreground" /> {{ t('История версий') }} </DialogTitle>
        <DialogDescription class="truncate">{{ pageTitle }}</DialogDescription>
      </DialogHeader>

      <p v-if="loading" class="text-sm text-muted-foreground" role="status">{{ t('Загружаем историю…') }}</p>
      <p v-else-if="loadError" class="text-sm text-destructive" role="alert">
        {{ loadError }}
        <Button
          type="button"
          variant="link"
          size="xs"
          class="h-auto border-0 p-0 text-sm font-normal text-destructive underline"
          @click="pageId != null && load(pageId)"
        >{{ t('Повторить') }}</Button>
      </p>
      <p v-else-if="revisions.length === 0" class="text-sm text-muted-foreground" data-test="wiki-revisions-empty"> {{ t('История правок пока пуста. Версии сохраняются при каждом изменении страницы.') }} </p>

      <ul
        v-else
        class="max-h-[60vh] divide-y divide-border overflow-y-auto rounded-md border border-border"
        data-test="wiki-revisions-list"
      >
        <li
          v-for="(rev, idx) in revisions"
          :key="rev.id"
          class="flex flex-col gap-1.5 px-3 py-2.5 text-sm"
          :data-revision-id="rev.id"
        >
          <div class="flex flex-wrap items-center gap-2">
            <span class="font-medium">{{ formatDate(rev.createdAt) }}</span>
            <span class="text-xs text-muted-foreground">{{ rev.editedByName ?? t('Неизвестный автор') }}</span>
            <span
              v-if="idx === 0"
              class="rounded bg-primary/10 px-1.5 py-0.5 text-xs font-medium text-primary"
            >
              {{ t('Текущая') }}
            </span>
            <Button
              v-if="canEdit && idx > 0"
              type="button"
              size="sm"
              variant="outline"
              class="ml-auto h-7 text-xs"
              data-test="wiki-restore-btn"
              :disabled="restoringId != null"
              @click="restore(rev)"
            >
              <RotateCcw class="size-3.5" />
              {{ restoringId === rev.id ? t('Восстанавливаем…') : t('Восстановить') }}
            </Button>
          </div>
          <div class="text-xs font-medium text-foreground">{{ rev.title }}</div>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            class="block h-auto w-full rounded border-0 p-0 text-left text-xs font-normal whitespace-normal [overflow-wrap:anywhere] text-muted-foreground hover:bg-transparent hover:text-foreground active:bg-transparent motion-safe:active:translate-y-0"
            @click="expandedId = expandedId === rev.id ? null : rev.id"
          >
            {{ expandedId === rev.id ? (plainTextOf(rev.content) || t('Пустой текст')) : snippetOf(rev.content) }}
          </Button>
        </li>
      </ul>

      <DialogFooter>
        <Button variant="ghost" :disabled="restoringId != null" @click="emit('update:open', false)">{{ t('Закрыть') }}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
