<script setup lang="ts">
// Редактор комментария с форматированием и упоминаниями.
//
// «@» — человек, «#» — запись системы. Упоминание записи на сервере превращается
// в настоящую связь, поэтому разметку узла задаёт общий с сервером формат
// (mention-suggest.ts), а не оформление на свой вкус.
//
// Простой текст по-прежнему уходит вместе с HTML: по нему работают поиск,
// уведомления и прежние записи ленты.
import { onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import { Editor, EditorContent } from '@tiptap/vue-3';
import StarterKit from '@tiptap/starter-kit';
import Mention from '@tiptap/extension-mention';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import Suggestion from '@tiptap/suggestion';
import { Extension } from '@tiptap/core';
import type { SuggestionOptions } from '@tiptap/suggestion';
import { api } from '../api';
import type { MentionUser } from './record-detail';
import { matchUsers, toRecordCandidates, moveIndex, type MentionCandidate } from './mention-suggest';
import { matchCommands, type SlashCommand, type SlashAction } from './slash-commands';
import { popupPosition } from './popup-position';
import { Bold, Italic, List, ListOrdered, Code, Quote } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { Toolbar, ToolbarGroup } from '@/components/ui/toolbar';
import { t } from '@/i18n';

const props = defineProps<{
  users: readonly MentionUser[];
  placeholder?: string;
  /** Разметка, с которой редактор открывается: правка готового комментария. */
  initialHtml?: string;
}>();

const emit = defineEmits<{ (e: 'submit'): void; (e: 'input'): void }>();

// Всплывающий список подсказок: состояние держим здесь, а не в расширении —
// так список рисуется обычной разметкой Vue и слушается клавишами.
const items = ref<MentionCandidate[]>([]);
// Меню «/»: отдельный список, потому что показывается по своим правилам и
// выполняет команду, а не вставляет узел.
const commands = ref<SlashCommand[]>([]);
const commandIndex = ref(0);
const commandAt = ref<{ left: number; top: number } | null>(null);
let runCommand: ((c: SlashCommand) => void) | null = null;
const activeIndex = ref(0);
const popupAt = ref<{ left: number; top: number } | null>(null);
let commandFn: ((c: MentionCandidate) => void) | null = null;

// Размеры списков заданы классами (w-72 и max-h-*); держим их здесь, чтобы
// считать положение до отрисовки — иначе список успевает мигнуть за краем экрана.
const MENTION_SIZE = { width: 288, height: 224 };
const COMMAND_SIZE = { width: 288, height: 256 };

function placeNear(rect: DOMRect | null | undefined, size: { width: number; height: number }) {
  if (!rect) return null;
  return popupPosition(
    { left: rect.left, top: rect.top, bottom: rect.bottom },
    size,
    { width: window.innerWidth, height: window.innerHeight },
  );
}

function closePopup(): void {
  items.value = [];
  popupAt.value = null;
  commandFn = null;
}

function pick(index: number): void {
  const item = items.value[index];
  if (item && commandFn) commandFn(item);
  closePopup();
}

/**
 * Подсказка для одного вида упоминаний. Кандидатов ищет переданная функция:
 * люди берутся из уже загруженного списка, записи — запросом к поиску.
 */
function suggestionFor(
  char: string,
  find: (query: string) => Promise<MentionCandidate[]> | MentionCandidate[],
): Omit<SuggestionOptions<MentionCandidate>, 'editor'> {
  return {
    char,
    items: async ({ query }) => find(query),
    render: () => ({
      onStart: (p) => {
        items.value = p.items;
        activeIndex.value = 0;
        commandFn = (c) => p.command(c as never);
        popupAt.value = placeNear(p.clientRect?.(), MENTION_SIZE);
      },
      onUpdate: (p) => {
        items.value = p.items;
        activeIndex.value = 0;
        commandFn = (c) => p.command(c as never);
        const next = placeNear(p.clientRect?.(), MENTION_SIZE);
        if (next) popupAt.value = next;
      },
      onKeyDown: ({ event }) => {
        if (!items.value.length) return false;
        if (event.key === 'ArrowDown') {
          activeIndex.value = moveIndex(activeIndex.value, 1, items.value.length);
          return true;
        }
        if (event.key === 'ArrowUp') {
          activeIndex.value = moveIndex(activeIndex.value, -1, items.value.length);
          return true;
        }
        if (event.key === 'Enter' || event.key === 'Tab') {
          pick(activeIndex.value);
          return true;
        }
        if (event.key === 'Escape') {
          closePopup();
          return true;
        }
        return false;
      },
      onExit: closePopup,
    }),
  };
}

/** Узел упоминания: тот же формат, что разбирает сервер. */
function mentionNode(kind: 'user' | 'record') {
  return Mention.extend({ name: kind === 'user' ? 'mention' : 'recordMention' }).configure({
    HTMLAttributes: { 'data-mention': kind },
    renderText: ({ node }) => String(node.attrs.label ?? node.attrs.id ?? ''),
    // label уже содержит символ упоминания («@login» / «#123 …») — дефолтный
    // renderHTML добавлял символ второй раз, получалось «@@admin».
    // options.HTMLAttributes здесь уже смержены с атрибутами узла (data-id и т.п.).
    renderHTML: ({ options, node }) => [
      'span', options.HTMLAttributes, String(node.attrs.label ?? node.attrs.id ?? ''),
    ],
    suggestion: suggestionFor(
      kind === 'user' ? '@' : '#',
      kind === 'user'
        ? (query) => matchUsers(props.users, query)
        : async (query) => {
            const q = query.trim();
            if (q.length < 2) return [];   // по одной букве поиск вернул бы половину базы
            try {
              return toRecordCandidates(await api.search(q));
            } catch {
              return [];   // сбой поиска не должен ломать набор текста
            }
          },
    ),
  });
}

/** Превратить текущий блок в выбранный. Диапазон «/…» редактор удаляет сам. */
function applyBlock(action: SlashAction, range: { from: number; to: number }): void {
  const chain = editor.value?.chain().focus().deleteRange(range);
  if (!chain) return;

  switch (action) {
    case 'heading': chain.setNode('heading', { level: 2 }).run(); break;
    case 'subheading': chain.setNode('heading', { level: 3 }).run(); break;
    case 'bulletList': chain.toggleBulletList().run(); break;
    case 'orderedList': chain.toggleOrderedList().run(); break;
    case 'taskList': chain.toggleTaskList().run(); break;
    case 'quote': chain.toggleBlockquote().run(); break;
    case 'codeBlock': chain.toggleCodeBlock().run(); break;
    case 'divider': chain.setHorizontalRule().run(); break;
    default: chain.run();
  }
}

function closeCommands(): void {
  commands.value = [];
  commandAt.value = null;
  runCommand = null;
}

function pickCommand(index: number): void {
  const cmd = commands.value[index];
  if (cmd && runCommand) runCommand(cmd);
  closeCommands();
}

/** Расширение «/»: меню блочных команд, как в блочных редакторах. */
const SlashMenu = Extension.create({
  name: 'slashMenu',
  addProseMirrorPlugins() {
    return [
      Suggestion({
        editor: this.editor,
        char: '/',
        // Только в начале блока: «/» посреди фразы — это обычный символ,
        // например в «км/ч» или в адресе.
        startOfLine: true,
        // В комментарии блоки документа (таблица, выноска, сворачиваемый блок)
        // неуместны — реплика в обсуждении не документ.
        items: ({ query }) => matchCommands(query)
          .filter((c) => !['table', 'callout', 'details'].includes(c.action)),
        render: () => ({
          onStart: (p) => {
            commands.value = p.items as SlashCommand[];
            commandIndex.value = 0;
            runCommand = (c) => applyBlock(c.action, p.range);
            commandAt.value = placeNear(p.clientRect?.(), COMMAND_SIZE);
          },
          onUpdate: (p) => {
            commands.value = p.items as SlashCommand[];
            commandIndex.value = 0;
            runCommand = (c) => applyBlock(c.action, p.range);
            const next = placeNear(p.clientRect?.(), COMMAND_SIZE);
            if (next) commandAt.value = next;
          },
          onKeyDown: ({ event }) => {
            if (!commands.value.length) return false;
            if (event.key === 'ArrowDown') {
              commandIndex.value = moveIndex(commandIndex.value, 1, commands.value.length);
              return true;
            }
            if (event.key === 'ArrowUp') {
              commandIndex.value = moveIndex(commandIndex.value, -1, commands.value.length);
              return true;
            }
            if (event.key === 'Enter' || event.key === 'Tab') {
              pickCommand(commandIndex.value);
              return true;
            }
            if (event.key === 'Escape') {
              closeCommands();
              return true;
            }
            return false;
          },
          onExit: closeCommands,
        }),
      }),
    ];
  },
});

const editor = shallowRef<Editor | undefined>(undefined);

editor.value = new Editor({
  content: props.initialHtml ?? '',
  extensions: [
    StarterKit.configure({ heading: { levels: [2, 3] } }),
    TaskList,
    TaskItem.configure({ nested: true }),
    SlashMenu,
    mentionNode('user'),
    mentionNode('record'),
  ],
  onUpdate: () => emit('input'),
  editorProps: {
    attributes: {
      class: 'min-h-[72px] px-3 py-2 text-sm focus:outline-none',
      'data-placeholder': props.placeholder ?? t('Написать комментарий… «/» — блоки, «@» — человек, «#» — запись'),
    },
    handleKeyDown: (_view, event) => {
      // Ctrl/Cmd+Enter отправляет — привычно по всем почтовым клиентам.
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
        emit('submit');
        return true;
      }
      return false;
    },
  },
});

onBeforeUnmount(() => {
  editor.value?.destroy();
  editor.value = undefined;
});

/** HTML и простой текст текущего черновика. Пусто — комментарий не набран. */
function read(): { html: string; text: string } {
  const e = editor.value;
  if (!e) return { html: '', text: '' };
  const text = e.getText({ blockSeparator: '\n' }).trim();
  return { html: text ? e.getHTML() : '', text };
}

function clear(): void {
  editor.value?.commands.clearContent(true);
}

/** Подставить сохранённую разметку (для правки существующего блока вики). */
function setHtml(html: string): void {
  editor.value?.commands.setContent(html || '', { emitUpdate: false });
}

/** Подставить готовый текст (ИИ-черновик отдаёт простой текст, без разметки). */
function setText(text: string): void {
  editor.value?.commands.setContent(text ? `<p>${escapeHtml(text)}</p>` : '', { emitUpdate: true });
}

/**
 * Дописать простой текст в конец черновика (например, вставка из Базы знаний),
 * не сбрасывая ранее набранное форматирование, списки и узлы упоминаний (#668).
 */
function appendText(text: string): void {
  const e = editor.value;
  const trimmed = text.trim();
  if (!e || !trimmed) return;
  const blockHtml = `<p>${escapeHtml(trimmed)}</p>`;
  const currentText = e.getText({ blockSeparator: '\n' }).trim();
  if (!currentText) {
    e.commands.setContent(blockHtml, { emitUpdate: true });
    return;
  }
  e.commands.insertContentAt(e.state.doc.content.size, blockHtml);
}

/** Экранирование: подставляемый текст не должен превращаться в разметку. */
function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/\n{2,}/g, '</p><p>').replace(/\n/g, '<br>');
}

function focus(): void {
  editor.value?.commands.focus('end');
}

defineExpose({ read, clear, focus, setText, setHtml, appendText });

// Список людей приходит асинхронно; пересобирать редактор из-за этого не нужно —
// подсказка читает props в момент запроса.
watch(() => props.users, () => undefined);
</script>

<template>
  <div class="rounded-md border border-input bg-transparent shadow-sm focus-within:ring-2 focus-within:ring-ring/50">
    <!-- панель форматирования -->
    <Toolbar
      v-if="editor"
      variant="plain"
      :aria-label="t('Форматирование комментария')"
      class="gap-0.5 border-b border-border px-1.5 py-1"
    >
      <ToolbarGroup class="gap-0.5">
        <Button
          v-for="btn in [
            { icon: Bold, title: t('Жирный'), is: 'bold', run: () => editor?.chain().focus().toggleBold().run() },
            { icon: Italic, title: t('Курсив'), is: 'italic', run: () => editor?.chain().focus().toggleItalic().run() },
            { icon: List, title: t('Список'), is: 'bulletList', run: () => editor?.chain().focus().toggleBulletList().run() },
            { icon: ListOrdered, title: t('Нумерованный список'), is: 'orderedList', run: () => editor?.chain().focus().toggleOrderedList().run() },
            { icon: Code, title: t('Код'), is: 'code', run: () => editor?.chain().focus().toggleCode().run() },
            { icon: Quote, title: t('Цитата'), is: 'blockquote', run: () => editor?.chain().focus().toggleBlockquote().run() },
          ]"
          :key="btn.title"
          type="button"
          variant="ghost"
          size="icon-xs"
          :selected="editor.isActive(btn.is)"
          :aria-pressed="editor.isActive(btn.is)"
          :aria-label="btn.title"
          :title="btn.title"
          class="rounded [&_svg:not(.v5b-glass-icon)]:size-3.5"
          :class="editor.isActive(btn.is) ? '' : 'text-muted-foreground hover:text-foreground'"
          @click="btn.run()"
        >
          <component :is="btn.icon" class="size-3.5" />
        </Button>
      </ToolbarGroup>
      <span class="ml-auto pr-1 text-xs text-muted-foreground">{{ t('/ — блоки · @ — человек · # — запись') }}</span>
    </Toolbar>

    <EditorContent :editor="editor" />

    <!-- меню блочных команд «/» -->
    <ul
      v-if="commands.length && commandAt"
      class="fixed z-50 max-h-[288px] w-[300px] overflow-y-auto rounded-popover bg-popover p-1 shadow-popover ring-1 ring-black/5"
      :style="{ left: commandAt.left + 'px', top: commandAt.top + 'px' }"
    >
      <li v-for="(cmd, i) in commands" :key="cmd.action">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          :selected="i === commandIndex"
          class="mx-0.5 flex h-auto w-[calc(100%-4px)] flex-col items-start justify-start gap-0 rounded-md px-2 py-1 text-left font-normal"
          @mousedown.prevent="pickCommand(i)"
        >
          <span class="text-sm font-medium">{{ cmd.title }}</span>
          <span class="text-xs text-muted-foreground">{{ cmd.hint }}</span>
        </Button>
      </li>
    </ul>

    <!-- подсказка упоминаний -->
    <ul
      v-if="items.length && popupAt"
      class="fixed z-50 max-h-[288px] w-[300px] overflow-y-auto rounded-popover bg-popover p-1 shadow-popover ring-1 ring-black/5"
      :style="{ left: popupAt.left + 'px', top: popupAt.top + 'px' }"
    >
      <li v-for="(item, i) in items" :key="`${item.kind}:${item.id}`">
        <Button
          type="button"
          variant="ghost"
          size="xs"
          :selected="i === activeIndex"
          class="mx-0.5 flex h-7 w-[calc(100%-4px)] justify-start gap-2 rounded-md px-2 text-left text-sm font-normal"
          @mousedown.prevent="pick(i)"
        >
          <span class="min-w-0 flex-1 truncate">{{ item.label }}</span>
          <span class="shrink-0 text-xs text-muted-foreground">{{ item.hint }}</span>
        </Button>
      </li>
    </ul>
  </div>
</template>

<style scoped>
:deep(.ProseMirror p.is-editor-empty:first-child::before) {
  content: attr(data-placeholder);
  color: var(--muted-foreground);
  float: left;
  height: 0;
  pointer-events: none;
}
:deep(.ProseMirror [data-mention]) {
  display: inline-block;
  border-radius: 8px;
  background: var(--muted);
  padding: 0.05rem 0.35rem;
  font-weight: 500;
  vertical-align: baseline;
}
:deep(.ProseMirror h2) { font-size: 1.05rem; font-weight: 600; margin: 0.4rem 0 0.2rem; }
:deep(.ProseMirror h3) { font-size: 0.95rem; font-weight: 600; margin: 0.35rem 0 0.15rem; }
:deep(.ProseMirror hr) { border: 0; border-top: 1px solid var(--border); margin: 0.6rem 0; }
:deep(.ProseMirror ul[data-type='taskList']) { list-style: none; padding-left: 0.25rem; }
:deep(.ProseMirror ul[data-type='taskList'] li) { display: flex; align-items: flex-start; gap: 0.4rem; }
:deep(.ProseMirror ul[data-type='taskList'] li > label) { margin-top: 0.15rem; }
:deep(.ProseMirror pre) {
  background: var(--muted);
  border-radius: 0.375rem;
  padding: 0.5rem 0.65rem;
  font-size: 0.8rem;
  overflow-x: auto;
}
:deep(.ProseMirror ul) { list-style: disc; padding-left: 1.25rem; }
:deep(.ProseMirror ol) { list-style: decimal; padding-left: 1.25rem; }
:deep(.ProseMirror blockquote) {
  border-left: 2px solid var(--border);
  padding-left: 0.75rem;
  color: var(--muted-foreground);
}
</style>
