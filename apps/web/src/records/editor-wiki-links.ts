// Ссылки `[[Название]]` и `[[Название|Подпись]]` в тексте статьи вики.
//
// В документе они остаются обычным текстом: так их хранит сервер и по этому же
// тексту собирает «Ссылаются на эту страницу» (apps/api/src/dev/wiki-links.ts).
// Здесь — только показ: в режиме чтения текст становится ссылкой. Это
// декорация, в сохраняемый HTML она не попадает, а при правке виден исходный
// текст со скобками.
//
// Не нашлось страницы с таким названием среди видимых читателю — текст остаётся
// как был: о существовании закрытой страницы интерфейс не сообщает.

import { Extension } from '@tiptap/core';
import { Plugin } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import type { WikiPageMeta } from '../api';

export interface WikiLinkTarget { id: number; href: string }
export type WikiLinkResolver = (title: string) => WikiLinkTarget | null;

/** То же правило, что у сервера: без учёта регистра и лишних пробелов. */
function normalizeTitle(title: string): string {
  return title.replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * Поиск страницы по названию. Из одноимённых берётся действующая, а не
 * архивная; сама открытая страница целью не бывает — как и на сервере.
 */
export function createWikiLinkResolver(
  pages: readonly WikiPageMeta[], currentId: number | null, hrefOf: (id: number) => string,
): WikiLinkResolver {
  const byTitle = new Map<string, WikiPageMeta>();
  for (const page of pages) {
    if (page.id === currentId) continue;
    const key = normalizeTitle(page.title);
    const known = byTitle.get(key);
    if (!known || (known.archivedAt && !page.archivedAt)) byTitle.set(key, page);
  }
  return (title) => {
    const found = byTitle.get(normalizeTitle(title));
    return found ? { id: found.id, href: hrefOf(found.id) } : null;
  };
}

function wikiLinkDecorations(doc: ProseMirrorNode, resolve: WikiLinkResolver): DecorationSet {
  const found: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    // Не-текстовые узлы занимают ровно один знак — смещение в строке равно
    // смещению в документе, даже если внутри ссылки есть жирный текст.
    const text = node.textBetween(0, node.content.size, undefined, '￼');
    for (const match of text.matchAll(/\[\[([^\]|\n]+?)(?:\|([^\]\n]*))?\]\]/g)) {
      const target = resolve(match[1]!);
      if (!target) continue;
      const start = pos + 1 + match.index;
      const end = start + match[0].length;
      const label = match[2]?.trim() ? match[2] : null;
      const from = label ? end - 2 - label.length : start + 2;
      const to = label ? end - 2 : from + match[1]!.length;
      found.push(
        Decoration.inline(start, from, { style: 'display: none' }),
        Decoration.inline(from, to, { nodeName: 'a', href: target.href, 'data-wiki-link': String(target.id) }),
        Decoration.inline(to, end, { style: 'display: none' }),
      );
    }
    return false;
  });
  return DecorationSet.create(doc, found);
}

/** Показ ссылок и переход по ним; работает только в режиме чтения. */
export function createWikiLinks(resolver: () => WikiLinkResolver | undefined, open: (id: number) => void) {
  return Extension.create({
    name: 'wikiLinks',
    addProseMirrorPlugins() {
      const { editor } = this;
      return [new Plugin({
        props: {
          decorations: (state) => {
            const resolve = resolver();
            return resolve && !editor.isEditable ? wikiLinkDecorations(state.doc, resolve) : null;
          },
          handleDOMEvents: {
            click: (_view, event) => {
              const link = (event.target as HTMLElement | null)?.closest?.('a[data-wiki-link]');
              // С Cmd/Ctrl/Shift ссылку открывает браузер — в новой вкладке.
              if (!link || event.metaKey || event.ctrlKey || event.shiftKey) return false;
              event.preventDefault();
              open(Number(link.getAttribute('data-wiki-link')));
              return true;
            },
          },
        },
      })];
    },
  });
}
