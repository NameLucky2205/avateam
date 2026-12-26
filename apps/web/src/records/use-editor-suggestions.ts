// Подсказки редактора: упоминания людей и записей, меню блочных команд «/».
//
// Общий модуль для обоих редакторов — комментария и страницы записи. Раньше всё
// это жило внутри редактора комментариев, из-за чего страница записи осталась
// без упоминаний и без «/», хотя нужны они там даже больше.

import { ref, type Ref } from 'vue';
import Mention from '@tiptap/extension-mention';
import Suggestion from '@tiptap/suggestion';
import { Extension, type AnyExtension } from '@tiptap/core';
import type { Editor } from '@tiptap/vue-3';
import { api } from '../api';
import type { MentionUser } from './record-detail';
import { matchUsers, toRecordCandidates, moveIndex, type MentionCandidate } from './mention-suggest';
import { matchCommands, type SlashCommand, type SlashAction } from './slash-commands';
import { popupPosition } from './popup-position';

/** Размеры списков заданы классами; держим их здесь, чтобы считать положение до отрисовки. */
const MENTION_SIZE = { width: 300, height: 288 };
const COMMAND_SIZE = { width: 300, height: 288 };

export interface Placement { left: number; top: number }

/**
 * Общая форма данных подсказки. Свои типы у Mention и у Suggestion не совпадают
 * (первый привязан к атрибутам своего узла), поэтому работаем с этой формой —
 * она описывает ровно то, чем мы пользуемся.
 */
interface SuggestProps {
  items: unknown[];
  command: (attrs: never) => void;
  clientRect?: (() => DOMRect | null) | null;
  range: { from: number; to: number };
}

export interface EditorSuggestions {
  /** Расширения для передачи в new Editor({ extensions }). */
  extensions: AnyExtension[];
  // упоминания
  mentionItems: Ref<MentionCandidate[]>;
  mentionIndex: Ref<number>;
  mentionAt: Ref<Placement | null>;
  pickMention: (index: number) => void;
  // команды «/»
  commands: Ref<SlashCommand[]>;
  commandIndex: Ref<number>;
  commandAt: Ref<Placement | null>;
  pickCommand: (index: number) => void;
}

function place(rect: DOMRect | null | undefined, size: { width: number; height: number }): Placement | null {
  if (!rect) return null;
  return popupPosition(
    { left: rect.left, top: rect.top, bottom: rect.bottom },
    size,
    { width: window.innerWidth, height: window.innerHeight },
  );
}

/**
 * Собрать подсказки для редактора.
 *
 * @param users     кто доступен для упоминания (список приходит асинхронно)
 * @param getEditor доступ к редактору: команды «/» меняют текущий блок
 * @param blocks    какие блочные команды разрешены; у комментария их меньше,
 *                  чем у страницы — таблицы в реплике неуместны
 */
export function createEditorSuggestions(
  users: () => readonly MentionUser[],
  getEditor: () => Editor | undefined,
  blocks?: (action: SlashAction, range: { from: number; to: number }) => void,
): EditorSuggestions {
  const mentionItems = ref<MentionCandidate[]>([]);
  const mentionIndex = ref(0);
  const mentionAt = ref<Placement | null>(null);
  let mentionCommand: ((c: MentionCandidate) => void) | null = null;

  const commands = ref<SlashCommand[]>([]);
  const commandIndex = ref(0);
  const commandAt = ref<Placement | null>(null);
  let runCommand: ((c: SlashCommand) => void) | null = null;

  function closeMention(): void {
    mentionItems.value = [];
    mentionAt.value = null;
    mentionCommand = null;
  }

  function pickMention(index: number): void {
    const item = mentionItems.value[index];
    if (item && mentionCommand) mentionCommand(item);
    closeMention();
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

  /** Общая обработка клавиш для обоих списков: стрелки, ввод, отмена. */
  function keyHandler(
    list: Ref<{ length: number }>, index: Ref<number>, pick: (i: number) => void, close: () => void,
  ) {
    return ({ event }: { event: KeyboardEvent }): boolean => {
      if (!list.value.length) return false;
      if (event.key === 'ArrowDown') { index.value = moveIndex(index.value, 1, list.value.length); return true; }
      if (event.key === 'ArrowUp') { index.value = moveIndex(index.value, -1, list.value.length); return true; }
      if (event.key === 'Enter' || event.key === 'Tab') { pick(index.value); return true; }
      if (event.key === 'Escape') { close(); return true; }
      return false;
    };
  }

  function mentionNode(kind: 'user' | 'record'): AnyExtension {
    return Mention.extend({ name: kind === 'user' ? 'mention' : 'recordMention' }).configure({
      HTMLAttributes: { 'data-mention': kind },
      renderText: ({ node }) => String(node.attrs.label ?? node.attrs.id ?? ''),
      // label уже содержит символ упоминания («@login» / «#123 …») — дефолтный
      // renderHTML добавлял символ второй раз, получалось «@@admin».
      // options.HTMLAttributes здесь уже смержены с атрибутами узла (data-id и т.п.).
      renderHTML: ({ options, node }) => [
        'span', options.HTMLAttributes, String(node.attrs.label ?? node.attrs.id ?? ''),
      ],
      suggestion: {
        char: kind === 'user' ? '@' : '#',
        items: async ({ query }: { query: string }) => {
          if (kind === 'user') return matchUsers(users(), query);
          const q = query.trim();
          // По одной букве поиск вернул бы половину базы — ждём осмысленный запрос.
          if (q.length < 2) return [];
          try {
            return toRecordCandidates(await api.search(q));
          } catch {
            return [];   // сбой поиска не должен мешать набору текста
          }
        },
        render: () => {
          const show = (p: SuggestProps, first: boolean): void => {
            mentionItems.value = p.items as MentionCandidate[];
            mentionIndex.value = 0;
            mentionCommand = (c) => p.command(c as never);
            const next = place(p.clientRect?.(), MENTION_SIZE);
            if (next || first) mentionAt.value = next;
          };
          return {
            onStart: (p: SuggestProps) => show(p, true),
            onUpdate: (p: SuggestProps) => show(p, false),
            onKeyDown: keyHandler(mentionItems, mentionIndex, pickMention, closeMention),
            onExit: closeMention,
          } as never;
        },
      },
    }) as AnyExtension;
  }

  const slashMenu = Extension.create({
    name: 'slashMenu',
    addProseMirrorPlugins() {
      return [
        Suggestion({
          editor: this.editor,
          char: '/',
          // Только в начале строки: «/» посреди фразы — обычный символ, например в «км/ч».
          startOfLine: true,
          items: ({ query }) => matchCommands(query),
          render: () => ({
            onStart: (p) => {
              commands.value = p.items as SlashCommand[];
              commandIndex.value = 0;
              runCommand = (c) => blocks?.(c.action, p.range);
              commandAt.value = place(p.clientRect?.(), COMMAND_SIZE);
            },
            onUpdate: (p) => {
              commands.value = p.items as SlashCommand[];
              commandIndex.value = 0;
              runCommand = (c) => blocks?.(c.action, p.range);
              const next = place(p.clientRect?.(), COMMAND_SIZE);
              if (next) commandAt.value = next;
            },
            onKeyDown: keyHandler(commands, commandIndex, pickCommand, closeCommands),
            onExit: closeCommands,
          }),
        }),
      ];
    },
  });

  const extensions: AnyExtension[] = [mentionNode('user'), mentionNode('record')];
  if (blocks) extensions.push(slashMenu as AnyExtension);

  // getEditor нужен вызывающему коду для команд; здесь он только фиксирует
  // зависимость, чтобы редактор точно существовал к моменту вызова.
  void getEditor;

  return {
    extensions,
    mentionItems, mentionIndex, mentionAt, pickMention,
    commands, commandIndex, commandAt, pickCommand,
  };
}
