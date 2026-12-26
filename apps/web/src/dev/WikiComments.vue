<script setup lang="ts">
// Комментарии читателей к странице вики (жучок №238, GitLab #194): править
// страницу может автор, а сказать ему «в пункте 3 устарел срок» — любой, кто
// её читает. Права считает сервер (dev/wiki-rights.ts): canEdit и canDelete
// приходят с каждым комментарием. Текст простой и выводится как текст.
import { computed, ref, watch } from 'vue';
import { api, type WikiComment } from '../api';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/sonner';
import { ChevronDown, ChevronRight, MessageSquare } from '@/components/icons';
import { t, intlLocale } from '@/i18n';

/** Тот же потолок, что на сервере (dev/wiki-comments.ts). */
const MAX_LENGTH = 4000;

const props = defineProps<{ pageId: number }>();

const comments = ref<WikiComment[]>([]);
const open = ref(false);
const loading = ref(false);
const loadError = ref<string | null>(null);
const draft = ref('');
const sending = ref(false);
const editingId = ref<number | null>(null);
const editText = ref('');
const saving = ref(false);
const deletingId = ref<number | null>(null);

const canSend = computed(() => draft.value.trim().length > 0 && !sending.value);
const canSave = computed(() => editText.value.trim().length > 0 && !saving.value);

function message(e: unknown, fallback: string): string {
  return e instanceof Error && e.message ? e.message : fallback;
}

/** «20 нояб. 2026 г., 12:00» — дата всегда с годом. */
function when(iso: string): string {
  return new Date(iso).toLocaleString(intlLocale(), {
    day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

async function load(pageId: number): Promise<void> {
  loading.value = true;
  loadError.value = null;
  try {
    const list = await api.boards.wikiComments(pageId);
    // Пока шёл ответ, открыли другую страницу — чужую ленту не показываем.
    if (pageId === props.pageId) comments.value = list;
  } catch (e) {
    if (pageId === props.pageId) loadError.value = message(e, t('Не удалось загрузить комментарии'));
  } finally {
    if (pageId === props.pageId) loading.value = false;
  }
}

watch(() => props.pageId, (pageId) => {
  comments.value = [];
  draft.value = '';
  editingId.value = null;
  deletingId.value = null;
  void load(pageId);
}, { immediate: true });

async function send(): Promise<void> {
  if (!canSend.value) return;
  const pageId = props.pageId;
  sending.value = true;
  try {
    const added = await api.boards.addWikiComment(pageId, draft.value.trim());
    if (pageId !== props.pageId) return;
    comments.value = [...comments.value, added];
    draft.value = '';
  } catch (e) {
    toast.error(message(e, t('Не удалось отправить комментарий')));
  } finally {
    sending.value = false;
  }
}

function startEdit(c: WikiComment): void {
  editingId.value = c.id;
  editText.value = c.text;
  deletingId.value = null;
}

async function saveEdit(): Promise<void> {
  const id = editingId.value;
  if (id == null || !canSave.value) return;
  const pageId = props.pageId;
  saving.value = true;
  try {
    const saved = await api.boards.editWikiComment(id, editText.value.trim());
    // Пока шло сохранение, открыли другую страницу — её ленту и начатую там правку не трогаем.
    if (pageId !== props.pageId) return;
    comments.value = comments.value.map((c) => (c.id === id ? saved : c));
    editingId.value = null;
  } catch (e) {
    toast.error(message(e, t('Не удалось сохранить комментарий')));
  } finally {
    saving.value = false;
  }
}

async function remove(id: number): Promise<void> {
  const pageId = props.pageId;
  try {
    await api.boards.deleteWikiComment(id);
    if (pageId === props.pageId) comments.value = comments.value.filter((c) => c.id !== id);
  } catch (e) {
    toast.error(message(e, t('Не удалось удалить комментарий')));
  } finally {
    if (pageId === props.pageId) deletingId.value = null;
  }
}

/** Подпись кнопки для экранного чтеца: у каждого комментария кнопки одинаковые. */
function label(action: string, c: WikiComment): string {
  return t('{v0} комментарий: {v1}, {v2}', { v0: action, v1: c.authorName, v2: when(c.createdAt) });
}
</script>

<template>
  <section class="mt-2 shrink-0 rounded-lg border border-border text-sm" data-test="wiki-comments">
    <Button
      type="button"
      variant="ghost"
      size="xs"
      class="h-auto w-full justify-start gap-1.5 rounded-lg border-0 px-3 py-1.5 text-left text-xs font-medium whitespace-normal text-muted-foreground hover:bg-transparent hover:text-foreground active:bg-transparent motion-safe:active:translate-y-0 [&_svg:not(.v5b-glass-icon)]:size-3.5"
      data-test="wiki-comments-toggle"
      :aria-expanded="open"
      aria-controls="wiki-comments-panel"
      @click="open = !open"
    >
      <component :is="open ? ChevronDown : ChevronRight" class="size-3.5" />
      <MessageSquare class="size-3.5" /> {{ t('Комментарии') }} <span v-if="comments.length" class="rounded-full bg-muted px-1.5 text-foreground">{{ comments.length }}</span>
      <span v-else-if="!loading && !loadError" class="font-normal">{{ t('— можно оставить вопрос или замечание автору') }}</span>
    </Button>

    <div v-if="open" id="wiki-comments-panel" class="border-t border-border px-3 py-2">
      <p v-if="loading" class="text-xs text-muted-foreground" role="status">{{ t('Загружаем…') }}</p>
      <p v-else-if="loadError" class="text-xs text-destructive" role="alert">
        {{ loadError }}
        <Button
          type="button"
          variant="link"
          size="xs"
          class="h-auto border-0 p-0 text-xs font-normal text-destructive underline"
          @click="load(pageId)"
        >{{ t('Повторить') }}</Button>
      </p>
      <template v-else>
        <p v-if="!comments.length" class="mb-2 text-xs text-muted-foreground">{{ t('Комментариев пока нет.') }}</p>
        <ul v-else class="mb-2 max-h-[30vh] space-y-2 overflow-y-auto">
          <li v-for="c in comments" :key="c.id" data-test="wiki-comment">
            <div class="flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground">
              <span class="font-medium text-foreground">{{ c.authorName }}</span>
              <span>{{ when(c.createdAt) }}</span>
              <span v-if="c.editedAt" :title="t('Изменён {v0}', { v0: when(c.editedAt) })">{{ t('изменён') }}</span>
              <template v-if="editingId !== c.id">
                <Button
                  v-if="c.canEdit"
                  type="button"
                  variant="link"
                  size="xs"
                  class="h-auto border-0 p-0 text-xs font-normal text-muted-foreground underline-offset-2 hover:text-foreground"
                  :aria-label="label(t('Изменить'), c)"
                  @click="startEdit(c)"
                >{{ t('Изменить') }}</Button>
                <template v-if="c.canDelete">
                  <Button
                    v-if="deletingId !== c.id"
                    type="button"
                    variant="link"
                    size="xs"
                    class="h-auto border-0 p-0 text-xs font-normal text-muted-foreground underline-offset-2 hover:text-destructive"
                    :aria-label="label(t('Удалить'), c)"
                    @click="deletingId = c.id"
                  >{{ t('Удалить') }}</Button>
                  <span v-else class="inline-flex gap-2">
                    <Button
                      type="button"
                      variant="link"
                      size="xs"
                      class="h-auto border-0 p-0 text-xs font-normal text-destructive underline"
                      @click="remove(c.id)"
                    >{{ t('Да, удалить') }}</Button>
                    <Button
                      type="button"
                      variant="link"
                      size="xs"
                      class="h-auto border-0 p-0 text-xs font-normal text-muted-foreground underline"
                      @click="deletingId = null"
                    >{{ t('Отмена') }}</Button>
                  </span>
                </template>
              </template>
            </div>
            <div v-if="editingId === c.id" class="mt-1 space-y-1">
              <textarea
                v-model="editText"
                rows="2"
                :maxlength="MAX_LENGTH"
                :aria-label="t('Текст комментария')"
                data-test="wiki-comment-edit"
                class="w-full rounded-md border border-border bg-background px-2 py-1 text-sm outline-none focus:border-primary"
                @keydown.ctrl.enter.prevent="saveEdit"
                @keydown.meta.enter.prevent="saveEdit"
              />
              <div class="flex gap-2">
                <Button type="button" size="sm" :disabled="!canSave" @click="saveEdit">{{ t('Сохранить') }}</Button>
                <Button type="button" size="sm" variant="outline" :disabled="saving" @click="editingId = null">{{ t('Отмена') }}</Button>
              </div>
            </div>
            <p v-else class="whitespace-pre-wrap break-words">{{ c.text }}</p>
          </li>
        </ul>

        <div class="flex items-end gap-2">
          <textarea
            v-model="draft"
            rows="2"
            :maxlength="MAX_LENGTH"
            :placeholder="t('Вопрос или замечание к странице')"
            :aria-label="t('Новый комментарий')"
            data-test="wiki-comment-new"
            class="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1 text-sm outline-none focus:border-primary"
            @keydown.ctrl.enter.prevent="send"
            @keydown.meta.enter.prevent="send"
          />
          <Button type="button" size="sm" :disabled="!canSend" @click="send">{{ t('Отправить') }}</Button>
        </div>
      </template>
    </div>
  </section>
</template>
