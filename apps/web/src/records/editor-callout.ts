// Блок-выноска: врезка с пометкой «важно», «осторожно», «сделано».
//
// Готового расширения нет, поэтому свой узел. Вид хранится атрибутом из
// закрытого перечня — сервер проверяет его тем же списком, и разметка переживает
// сохранение и очистку.

import { Node, mergeAttributes } from '@tiptap/core';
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
    return {
      setCallout: (kind: CalloutKind) => ({ commands }) => commands.wrapIn(this.name, { kind }),
      toggleCallout: (kind: CalloutKind) => ({ commands }) => commands.toggleWrap(this.name, { kind }),
      unsetCallout: () => ({ commands }) => commands.lift(this.name),
    };
  },
});
