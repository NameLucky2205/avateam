<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, ref, watch } from 'vue';
import { sanitizeCommentHtml } from './comment-html';
import { canonicalTeamerpGitReferences } from '../lib/teamerp-links';
import ActionFiles from './ActionFiles.vue';
import { imagePointLabel } from './image-markup';
import CallSummary from '../channels/CallSummary.vue';
import { authorBadge } from '../holidays/state';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover';
import { Reply, Pencil, Trash2, Pin, PinOff, SmilePlus, Lock, Check, X } from '@/components/icons';
import {
  type RecordAction, type FeedViewer,
  actionMark, mergedFromId, initials, formatDateTime, mentionSegments, withMentionNames,
  reactionsOf, isDeleted, isHidden, isEdited, canManageComment, canEditComment,
  QUICK_REACTIONS, type MentionUser,
} from './record-detail';
import { t } from '@/i18n';
// Тот же редактор, что у нового комментария: правка не должна терять оформление.
const RichCommentEditor = defineAsyncComponent(() => import('./RichCommentEditor.vue'));

const props = defineProps<{
  action: RecordAction;
  authorName: string;
  viewer: FeedViewer | null;
  /** id текущего пользователя — для подсветки «моих» реакций. */
  myUserId: number | null;
  /** Вложенный (ответ в треде) — рисуем с отступом и тоньше. */
  reply?: boolean;
  /** Идёт сохранение правки этого комментария — блокируем повторную отправку. */
  saving?: boolean;
  /** Логин → имя: упоминание показываем именем, а не логином. */
  people?: ReadonlyMap<string, string>;
  /** Люди для «@» в редакторе правки. */
  users?: readonly MentionUser[];
}>();

const emit = defineEmits<{
  (e: 'reply', action: RecordAction): void;
  (e: 'edit', payload: { actionId: number; text: string; html: string }): void;
  (e: 'delete', actionId: number): void;
  (e: 'pin', payload: { actionId: number; pinned: boolean }): void;
  (e: 'react', payload: { action: RecordAction; emoji: string }): void;
  (e: 'open-record', recordId: number): void;
}>();

const deleted = computed(() => isDeleted(props.action));
const hidden = computed(() => isHidden(props.action));
const edited = computed(() => isEdited(props.action));
const mark = computed(() => actionMark(props.action));
const mergedFrom = computed(() => mergedFromId(props.action));
const reactions = computed(() => reactionsOf(props.action));
const canManage = computed(() => canManageComment(props.action, props.viewer));
// Править текст может только автор (даже админ — нет); удаление/закрепление — canManage.
const canEdit = computed(() => canEditComment(props.action, props.viewer));
const segments = computed(() => mentionSegments(canonicalTeamerpGitReferences(props.action.text ?? ''), props.people));

function makeRecordMentionsAccessible(html: string): string {
  // После DOMPurify.sanitize делаем упоминания записей доступными с клавиатуры (WCAG 2.1.1 / 4.1.2).
  return html.replace(/<span\b([^>]*\bdata-mention="record"[^>]*)>/gi, (_m, attrs: string) => {
    const withRole = /\brole=/.test(attrs) ? attrs : `${attrs} role="button"`;
    const withTab = /\btabindex=/.test(withRole) ? withRole : `${withRole} tabindex="0"`;
    return `<span${withTab}>`;
  });
}

// Оформленный комментарий: HTML лежит в payload и уже очищен сервером. Чистим
// ещё раз здесь — защита в два слоя дешевле разбора последствий, а старые
// комментарии (их подавляющее большинство) остаются простым текстом.
const richHtml = computed<string>(() => {
  const raw = (props.action.payload as { html?: unknown } | null)?.html;
  return typeof raw === 'string' && raw.trim()
    ? makeRecordMentionsAccessible(withMentionNames(sanitizeCommentHtml(raw), props.people))
    : '';
});

/**
 * Переход по упоминанию записи (мышью и с клавиатуры по Enter/Space).
 * Ссылку не рисуем тегом <a>: карточка открывается внутри приложения.
 */
function openRecordMention(event: Event): void {
  const el = (event.target as HTMLElement | null)?.closest('[data-mention="record"]');
  const id = Number(el?.getAttribute('data-id'));
  if (Number.isInteger(id) && id > 0) {
    event.preventDefault();
    emit('open-record', id);
  }
}

function onRichClick(event: MouseEvent): void {
  openRecordMention(event);
}

function onRichKeydown(event: KeyboardEvent): void {
  openRecordMention(event);
}

function reactedByMe(users: number[]): boolean {
  return props.myUserId != null && users.includes(props.myUserId);
}

// ── инлайн-правка ──
/*
 * Правка — в том же редакторе, что и новый комментарий.
 *
 * Был простой textarea: жирное слово превращалось в текст, а после
 * «Сохранить» оформление пропадало совсем (жучок №189). Редактор открывается с
 * прежней разметкой (у старых комментариев её нет — тогда с текстом).
 */
type EditorApi = { read: () => { html: string; text: string }; focus: () => void };
const editing = ref(false);
const editorRef = ref<EditorApi | null>(null);
const hasEditText = ref(true);
/** Чем открыть редактор: прежняя разметка, у старых комментариев — их текст. */
const editInitialHtml = ref('');

function escapeText(text: string): string {
  const safe = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `<p>${safe.replace(/\n{2,}/g, '</p><p>').replace(/\n/g, '<br>')}</p>`;
}

function startEdit(): void {
  const raw = (props.action.payload as { html?: unknown } | null)?.html;
  editInitialHtml.value = typeof raw === 'string' && raw.trim()
    ? sanitizeCommentHtml(raw)
    : escapeText(props.action.text ?? '');
  hasEditText.value = Boolean(props.action.text?.trim());
  editing.value = true;
}
// Редактор приезжает отдельным куском: фокус ставим, когда он появился.
watch(editorRef, (ed) => { if (ed && editing.value) void nextTick(() => ed.focus()); });
function cancelEdit(): void {
  editing.value = false;
}
function onEditInput(): void {
  hasEditText.value = Boolean(editorRef.value?.read().text);
}
function submitEdit(): void {
  if (props.saving) return;
  const draft = editorRef.value?.read();
  if (!draft?.text) return;
  emit('edit', { actionId: props.action.id, text: draft.text, html: draft.html });
}

// Выходим из режима правки только когда действие реально обновилось (успешное
// сохранение меняет editedAt/текст, смена записи — id, удаление — isDeleted).
// При ошибке сохранения action не меняется, и редактор остаётся открытым с правкой (#748).
watch(
  [
    () => props.action.id,
    () => props.action.editedAt,
    () => props.action.text,
    () => (props.action.payload as { html?: unknown } | null)?.html,
    () => props.action.isDeleted,
  ],
  cancelEdit,
);
</script>

<template>
  <div class="flex gap-3" :class="reply ? 'pl-6' : ''">
    <Avatar :holiday-icon="authorBadge(action)" :class="reply ? 'size-7 shrink-0' : 'size-8 shrink-0'">
      <AvatarFallback class="text-[11px]">{{ initials(authorName) }}</AvatarFallback>
    </Avatar>
    <div class="min-w-0 flex-1">
      <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span class="text-sm font-medium">{{ authorName }}</span>
        <Badge
          v-if="hidden"
          class="gap-1 border-status-warning-border bg-status-warning-bg text-status-warning-fg text-[10px]"
        >
          <Lock class="size-3" /> {{ t('Внутренний') }} </Badge>
        <Badge v-if="mark" :class="mark.cls" class="text-[10px]">{{ mark.label }}</Badge>
        <Badge
          v-if="mergedFrom" variant="outline" class="text-[10px]"
          :title="t('Перенесено при объединении из записи #{v0}', { v0: mergedFrom })"
        >{{ t('из #') }}{{ mergedFrom }}</Badge>
        <span class="text-xs text-muted-foreground">{{ formatDateTime(action.createdAt) }}</span>
        <span v-if="edited && !deleted" class="text-xs text-muted-foreground">{{ t('(изменено)') }}</span>
      </div>

      <!-- удалённый комментарий -->
      <p v-if="deleted" class="mt-1 text-sm italic text-muted-foreground">{{ t('Комментарий удалён') }}</p>

      <!-- режим правки -->
      <div v-else-if="editing" class="mt-1.5">
        <RichCommentEditor
          ref="editorRef"
          :users="users ?? []"
          :initial-html="editInitialHtml"
          :placeholder="t('Текст комментария…')"
          @input="onEditInput"
          @submit="submitEdit"
        />
        <div class="mt-1.5 flex items-center gap-1.5">
          <Button type="button" variant="default" size="sm" :disabled="!hasEditText || Boolean(saving)" @click="submitEdit">
            <Check class="size-4" /> {{ t('Сохранить') }} </Button>
          <Button type="button" variant="ghost" size="sm" @click="cancelEdit">
            <X class="size-4" /> {{ t('Отмена') }} </Button>
        </div>
      </div>

      <!-- оформленный комментарий (редактор): упоминания записей доступны и мышью, и с клавиатуры (Enter/Space). -->
      <div
        v-else-if="richHtml"
        class="comment-rich mt-1 break-words text-sm"
        @click="onRichClick"
        @keydown.enter="onRichKeydown"
        @keydown.space="onRichKeydown"
        v-html="richHtml"
      ></div>

      <!-- текст с подсветкой @упоминаний -->
      <p v-else-if="action.text" class="mt-1 whitespace-pre-wrap break-words text-sm">
        <template v-for="(seg, si) in segments" :key="si"><span
          v-if="seg.mention" class="font-medium text-primary" :title="seg.login ? '@' + seg.login : undefined"
        >{{ seg.text }}</span><template v-else>{{ seg.text }}</template></template>
      </p>

      <CallSummary v-if="!deleted && action.type === 'call'" :action-id="action.id" :payload="action.payload ?? null" />
      <p v-if="!deleted && !editing && imagePointLabel(action.payload)" class="mt-1 text-xs text-muted-foreground">
        {{ imagePointLabel(action.payload) }}
      </p>
      <ActionFiles v-if="!deleted && !editing" :payload="action.payload ?? null" />

      <!-- реакции + действия (скрываем при правке) -->
      <div v-if="!editing" class="mt-1.5 flex flex-wrap items-center gap-1">
        <Button
          v-for="r in reactions" :key="r.emoji"
          type="button"
          variant="outline"
          size="xs"
          :selected="reactedByMe(r.users)"
          class="h-auto gap-1 rounded-full px-2 py-0.5 text-xs font-normal shadow-none"
          :class="reactedByMe(r.users) ? '' : 'text-muted-foreground'"
          @click="emit('react', { action, emoji: r.emoji })"
        >
          <span>{{ r.emoji }}</span>
          <span class="tabular-nums">{{ r.users.length }}</span>
        </Button>

        <template v-if="!deleted">
          <Popover>
            <PopoverTrigger as-child>
              <Button
                type="button"
                variant="outline"
                size="icon-xs"
                class="size-6 rounded-full border-dashed bg-transparent text-muted-foreground shadow-none hover:border-primary hover:bg-transparent hover:text-primary [&_svg:not(.v5b-glass-icon)]:size-3.5"
                :title="t('Добавить реакцию')"
                :aria-label="t('Добавить реакцию')"
              ><SmilePlus class="size-3.5" /></Button>
            </PopoverTrigger>
            <PopoverContent class="w-auto p-1" align="start">
              <div class="flex gap-0.5">
                <Button
                  v-for="emoji in QUICK_REACTIONS" :key="emoji"
                  type="button"
                  variant="ghost"
                  size="xs"
                  class="h-auto rounded-md px-1.5 py-1 text-base font-normal"
                  @click="emit('react', { action, emoji })"
                >{{ emoji }}</Button>
              </div>
            </PopoverContent>
          </Popover>

          <!-- ответить (только для верхнего уровня — одного уровня вложенности достаточно) -->
          <Button
            v-if="!reply"
            type="button"
            variant="ghost"
            size="xs"
            class="h-auto gap-1 rounded-full px-2 py-0.5 text-xs font-normal text-muted-foreground hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5"
            @click="emit('reply', action)"
          ><Reply class="size-3.5" /> {{ t('Ответить') }}</Button>

          <!-- закрепить/открепить (верхний уровень, по правам) -->
          <Button
            v-if="!reply && canManage"
            type="button"
            variant="ghost"
            size="xs"
            :selected="Boolean(action.isPinned)"
            class="h-auto gap-1 rounded-full px-2 py-0.5 text-xs font-normal [&_svg:not(.v5b-glass-icon)]:size-3.5"
            :class="action.isPinned ? '' : 'text-muted-foreground hover:text-foreground'"
            :title="action.isPinned ? t('Открепить') : t('Закрепить')"
            @click="emit('pin', { actionId: action.id, pinned: !action.isPinned })"
          >
            <PinOff v-if="action.isPinned" class="size-3.5" />
            <Pin v-else class="size-3.5" />
            {{ action.isPinned ? t('Открепить') : t('Закрепить') }}
          </Button>

          <!-- править: только автор комментария -->
          <Button
            v-if="canEdit"
            type="button"
            variant="ghost"
            size="xs"
            class="h-auto gap-1 rounded-full px-2 py-0.5 text-xs font-normal text-muted-foreground hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5"
            @click="startEdit"
          ><Pencil class="size-3.5" /> {{ t('Править') }}</Button>

          <!-- удалить (по правам) -->
          <Button
            v-if="canManage"
            type="button"
            variant="ghost"
            size="xs"
            class="h-auto gap-1 rounded-full px-2 py-0.5 text-xs font-normal text-muted-foreground hover:bg-[var(--v5b-destructive-soft-bg)] hover:text-[var(--v5b-destructive-soft-fg)] [&_svg:not(.v5b-glass-icon)]:size-3.5"
            @click="emit('delete', action.id)"
          ><Trash2 class="size-3.5" /> {{ t('Удалить') }}</Button>
        </template>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* Оформление комментария: списки и цитаты сбрасываются базовыми стилями Tailwind,
   поэтому возвращаем им вид явно — иначе список выглядит как обычные абзацы. */
.comment-rich :deep(h2) { font-size: 1.05rem; font-weight: 600; margin: 0.4rem 0 0.2rem; }
.comment-rich :deep(h3) { font-size: 0.95rem; font-weight: 600; margin: 0.35rem 0 0.15rem; }
.comment-rich :deep(hr) { border: 0; border-top: 1px solid var(--border); margin: 0.6rem 0; }
.comment-rich :deep(pre) {
  background: var(--muted);
  border-radius: var(--ds-radius-md);
  padding: 0.5rem 0.65rem;
  font-size: 0.8rem;
  overflow-x: auto;
}
.comment-rich :deep(ul[data-type='taskList']) { list-style: none; padding-left: 0.25rem; }
.comment-rich :deep(ul[data-type='taskList'] li) { display: flex; align-items: flex-start; gap: 0.4rem; }
.comment-rich :deep(ul) { list-style: disc; padding-left: 1.25rem; }
.comment-rich :deep(ol) { list-style: decimal; padding-left: 1.25rem; }
.comment-rich :deep(p + p) { margin-top: 0.375rem; }
.comment-rich :deep(blockquote) {
  border-left: 2px solid var(--border);
  padding-left: 0.75rem;
  color: var(--muted-foreground);
}
.comment-rich :deep(code) {
  border-radius: var(--ds-radius-sm);
  background: var(--muted);
  padding: 0.05rem 0.25rem;
  font-size: 0.85em;
}
.comment-rich :deep([data-mention]) {
  display: inline-block;
  border-radius: var(--ds-radius-lg);
  background: var(--muted);
  padding: 0.05rem 0.35rem;
  font-weight: 500;
  vertical-align: baseline;
}
.comment-rich :deep([data-mention="record"]) { cursor: pointer; }
.comment-rich :deep([data-mention="record"]:hover) { text-decoration: underline; }
.comment-rich :deep([data-mention="record"]:focus-visible) {
  outline: var(--focus-width) solid var(--control-focus-ring);
  outline-offset: 1px;
}
</style>
