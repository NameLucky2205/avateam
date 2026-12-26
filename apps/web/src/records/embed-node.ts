/**
 * Узел «встроенный документ» для редактора страницы записи.
 *
 * Хранится одной ссылкой (data-href) — адрес показа выводится из неё при
 * отрисовке. Так в базе лежит то, что человек вставил, а не служебный адрес
 * Google, который у них меняется от версии к версии.
 *
 * Санитайзер страницы на сервере пропускает ограниченный набор разметки,
 * поэтому узел рисуется обычной ссылкой в <figure> с пометкой — а iframe
 * добавляется уже в браузере (см. mountEmbeds). Разметка, доехавшая до базы,
 * остаётся безопасной: никакого чужого <iframe> в хранимом HTML нет.
 */
import { Node, mergeAttributes } from '@tiptap/core';
import { embedOf } from './embed-url';
import { t } from '@/i18n';

export interface EmbedAttrs {
  href: string;
}

export const EmbedNode = Node.create({
  name: 'externalEmbed',
  group: 'block',
  atom: true,
  draggable: true,

  addAttributes() {
    return {
      href: {
        default: '',
        parseHTML: (el) => el.getAttribute('data-href') ?? '',
        renderHTML: (attrs) => ({ 'data-href': attrs.href }),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'figure[data-embed]' }];
  },

  /**
   * Показ в редакторе: рамка с документом и подпись со ссылкой.
   *
   * iframe живёт только в браузере — в хранимой разметке остаётся ссылка.
   * Документ виден тому, у кого есть к нему доступ; чужому Google и Figma
   * покажут свой экран входа, и это правильно: прав мы не выдаём.
   */
  addNodeView() {
    return ({ node }) => {
      const href = String(node.attrs.href ?? '');
      const info = embedOf(href);

      const figure = document.createElement('figure');
      figure.className = 'record-embed my-3 overflow-hidden rounded-lg border border-border';
      figure.dataset.embed = info?.kind ?? 'link';

      if (info) {
        const frame = document.createElement('iframe');
        frame.src = info.src;
        frame.loading = 'lazy';
        frame.referrerPolicy = 'no-referrer-when-downgrade';
        // Рамка чужая: не пускаем её к нашим формам и всплывающим окнам.
        frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-popups');
        frame.className = 'block w-full';
        frame.style.height = '420px';
        frame.style.border = '0';
        figure.append(frame);
      }

      const caption = document.createElement('figcaption');
      caption.className = 'flex items-center gap-2 border-t border-border bg-muted/40 px-2 py-1 text-xs';
      const link = document.createElement('a');
      link.href = href;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.className = 'min-w-0 flex-1 truncate text-primary hover:underline';
      link.textContent = info ? t('{v0} — открыть оригинал', { v0: info.label }) : href;
      caption.append(link);
      figure.append(caption);

      return { dom: figure };
    };
  },

  renderHTML({ HTMLAttributes, node }) {
    const href = String(node.attrs.href ?? '');
    const info = embedOf(href);
    return [
      'figure',
      mergeAttributes(HTMLAttributes, { 'data-embed': info?.kind ?? 'link', class: 'record-embed' }),
      ['a', { href, target: '_blank', rel: 'noopener noreferrer' }, info ? `${info.label}: ${href}` : href],
    ];
  },
});
