// Блок-выноска: врезка с пометкой «важно», «осторожно», «сделано».
//
// Готового расширения нет, поэтому свой узел. Вид хранится атрибутом из
// закрытого перечня — сервер проверяет его тем же списком, и разметка переживает
// сохранение и очистку.

import { Node, mergeAttributes } from '@tiptap/core';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { type EditorState, NodeSelection } from '@tiptap/pm/state';
import { liftTarget } from '@tiptap/pm/transform';
import { i18n } from '@/i18n';

export const CALLOUT_KINDS = ['info', 'warn', 'success', 'danger', 'note'] as const;
export type CalloutKind = (typeof CALLOUT_KINDS)[number];

export const CALLOUT_LABELS: Record<CalloutKind, string> = {
  info: i18n('Заметка'),
  warn: i18n('Внимание'),
  success: i18n('Готово'),
  danger: i18n('Опасно'),
  note: i18n('На полях'),
};

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    callout: {
      setCallout: (kind: CalloutKind) => ReturnType;
      toggleCallout: (kind: CalloutKind) => ReturnType;
      unsetCallout: () => ReturnType;
    };
  }
}

function findEnclosingCallout(
  state: EditorState,
  nodeName: string,
): { pos: number; node: ProseMirrorNode } | null {
  const { selection } = state;
  if (selection instanceof NodeSelection && selection.node.type.name === nodeName) {
    return { pos: selection.from, node: selection.node };
  }
  const { $from } = selection;
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    const node = $from.node(depth);
    if (node.type.name === nodeName) {
      return { pos: $from.before(depth), node };
    }
  }
  return null;
}

export const Callout = Node.create({
  name: 'callout',
  group: 'block',
  content: 'block+',
  defining: true,

  addAttributes() {
    return {
      kind: {
        default: 'info' as CalloutKind,
        parseHTML: (element) => {
          const raw = element.getAttribute('data-callout');
          // Неизвестный вид — это чужая или испорченная разметка: приводим к
          // самому безобидному, а не рисуем «опасно» по чьей-то воле.
          return (CALLOUT_KINDS as readonly string[]).includes(raw ?? '') ? raw : 'info';
        },
        renderHTML: (attributes) => ({ 'data-callout': attributes.kind }),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'aside[data-callout]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['aside', mergeAttributes(HTMLAttributes), 0];
  },

  addCommands() {
    const liftWholeCallout = (
      state: EditorState,
      tr: EditorState['tr'],
      dispatch: ((tr: EditorState['tr']) => void) | undefined,
      found: { pos: number; node: ProseMirrorNode },
    ): boolean => {
      const $start = tr.doc.resolve(found.pos + 1);
      const $end = tr.doc.resolve(found.pos + found.node.nodeSize - 1);
      const range = $start.blockRange($end);
      const target = range ? liftTarget(range) : null;
      if (range == null || target == null) return false;
      if (dispatch) dispatch(tr.lift(range, target));
      return true;
    };

    return {
      setCallout: (kind: CalloutKind) => ({ state, tr, dispatch, commands }) => {
        const found = findEnclosingCallout(state, this.name);
        if (found) {
          if (found.node.attrs.kind === kind) return true;
          if (dispatch) {
            dispatch(tr.setNodeMarkup(found.pos, undefined, { ...found.node.attrs, kind }));
          }
          return true;
        }
        return commands.wrapIn(this.name, { kind });
      },
      toggleCallout: (kind: CalloutKind) => ({ state, tr, dispatch, commands }) => {
        const found = findEnclosingCallout(state, this.name);
        if (found) {
          // Тот же вид — снимаем всю выноску целиком (без расщепления многоабзацной).
          if (found.node.attrs.kind === kind) {
            return liftWholeCallout(state, tr, dispatch, found) || commands.lift(this.name);
          }
          // Другой вид — меняем атрибут существующей выноски вместо вложенной (#695).
          if (dispatch) {
            dispatch(tr.setNodeMarkup(found.pos, undefined, { ...found.node.attrs, kind }));
          }
          return true;
        }
        return commands.wrapIn(this.name, { kind });
      },
      unsetCallout: () => ({ state, tr, dispatch, commands }) => {
        const found = findEnclosingCallout(state, this.name);
        if (found && liftWholeCallout(state, tr, dispatch, found)) return true;
        return commands.lift(this.name);
      },
    };
  },
});
