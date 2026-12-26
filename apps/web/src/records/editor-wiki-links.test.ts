// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import type { WikiPageMeta } from '../api';
import { createWikiLinkResolver, createWikiLinks } from './editor-wiki-links';

const page = (id: number, title: string, archivedAt: string | null = null): WikiPageMeta => ({
  id, title, archivedAt, parentId: null, kind: 'page', position: id, icon: null, isFavorite: false,
  updatedAt: '2026-12-13T10:00:00.000Z',
} as WikiPageMeta);
const href = (id: number): string => `#view=dev&wiki=${id}`;
const PAGES = [page(1, 'Главная'), page(2, 'Как мы работаем'), page(3, 'План', '2026-12-01T00:00:00.000Z'), page(4, 'План')];

let editor: Editor | undefined;
afterEach(() => { editor?.destroy(); editor = undefined; });

function build(content: string, editable = false, open = vi.fn()) {
  const resolve = createWikiLinkResolver(PAGES, 1, href);
  editor = new Editor({
    element: document.createElement('div'), content, editable,
    extensions: [StarterKit.configure({ link: false }), createWikiLinks(() => resolve, open)],
  });
  const links = () => [...editor!.view.dom.querySelectorAll<HTMLAnchorElement>('a[data-wiki-link]')];
  return { links, open };
}

describe('createWikiLinkResolver', () => {
  const resolve = createWikiLinkResolver(PAGES, 1, href);
  it('ищет без учёта регистра и лишних пробелов', () => {
    expect(resolve('  как  МЫ работаем ')).toEqual({ id: 2, href: '#view=dev&wiki=2' });
  });
  it('из одноимённых берёт действующую страницу, а не архивную', () => {
    expect(resolve('План')?.id).toBe(4);
  });
  it('не находит незнакомое название и саму открытую страницу', () => {
    expect(resolve('Секретная')).toBeNull();
    expect(resolve('Главная')).toBeNull();
  });
});

describe('ссылки [[…]] в тексте статьи', () => {
  it('в чтении показывает название ссылкой и открывает страницу по щелчку', () => {
    const { links, open } = build('<p>См. [[Как мы работаем]].</p>');
    expect(links().map((a) => [a.textContent, a.getAttribute('href')])).toEqual([['Как мы работаем', '#view=dev&wiki=2']]);
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    links()[0]!.dispatchEvent(click);
    expect(open).toHaveBeenCalledExactlyOnceWith(2);
    expect(click.defaultPrevented).toBe(true);
  });

  it('щелчок с Cmd или Ctrl оставляет браузеру — новая вкладка', () => {
    const { links, open } = build('<p>[[План]]</p>');
    const click = new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true });
    links()[0]!.dispatchEvent(click);
    expect(open).not.toHaveBeenCalled();
    expect(click.defaultPrevented).toBe(false);
  });

  it('показывает подпись после «|», а скобки и название прячет', () => {
    const { links } = build('<p>А [[План|что дальше]] Б</p>');
    expect(links().map((a) => a.textContent)).toEqual(['что дальше']);
    const hidden = [...editor!.view.dom.querySelectorAll<HTMLElement>('span')].filter((s) => s.style.display === 'none');
    expect(hidden.map((s) => s.textContent)).toEqual(['[[План|', ']]']);
  });

  it('верно считает место после переноса строки и внутри выделенного текста', () => {
    const { links } = build('<p>Раз<br>два <strong>[[План]]</strong></p><ul><li><p>[[Как мы работаем]]</p></li></ul>');
    expect(links().map((a) => a.textContent)).toEqual(['План', 'Как мы работаем']);
  });

  it('неизвестное название остаётся текстом', () => {
    const { links } = build('<p>[[Секретная]]</p>');
    expect(links()).toEqual([]);
    expect(editor!.view.dom.textContent).toBe('[[Секретная]]');
  });

  it('при правке виден исходный текст; в сохраняемый HTML ссылка не попадает', () => {
    const { links } = build('<p>[[План]]</p>');
    expect(links()).toHaveLength(1);
    expect(editor!.getHTML()).toBe('<p>[[План]]</p>');
    editor!.setEditable(true);
    expect(links()).toEqual([]);
    editor!.setEditable(false);
    expect(links()).toHaveLength(1);
  });
});
