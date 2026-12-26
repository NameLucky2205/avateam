// Удалённые комментарии в ленте и в счётчике (жучки №116 п. 6, №189).
import { describe, test, expect } from 'vitest';
import { visibleComments, liveCommentCount, withMentionNames, type RecordAction } from './record-detail';

const comment = (id: number, over: Partial<RecordAction> = {}): RecordAction => ({
  id, type: 'comment', direction: null, channel: null, text: `текст ${id}`,
  payload: null, authorId: 1, createdAt: '2026-10-10T10:00:00.000Z', ...over,
});

describe('visibleComments', () => {
  test('удалённый комментарий без ответов из ленты уходит', () => {
    const list = [comment(1), comment(2, { isDeleted: true, text: null })];
    expect(visibleComments(list).map((c) => c.id)).toEqual([1]);
  });

  test('на удалённый ответили — плашка остаётся, иначе ответ повиснет без контекста', () => {
    const list = [comment(1, { isDeleted: true, text: null }), comment(2, { parentActionId: 1 })];
    expect(visibleComments(list).map((c) => c.id)).toEqual([1, 2]);
  });

  test('ответ, который сам удалён, родителя не держит', () => {
    const list = [comment(1, { isDeleted: true }), comment(2, { parentActionId: 1, isDeleted: true })];
    expect(visibleComments(list)).toEqual([]);
  });
});

describe('liveCommentCount', () => {
  test('«Комментарии · N» считает только живые', () => {
    expect(liveCommentCount([comment(1, { isDeleted: true }), comment(2), comment(3)])).toBe(2);
  });
});

describe('withMentionNames (жучок №116, п. 2)', () => {
  const names = new Map([['admin', 'Иван Соколов'], ['x', '<b>Злой</b>']]);

  test('упоминание в оформленном комментарии показывает имя, а не логин', () => {
    const html = '<p>Привет, <span data-mention="user" data-id="1">@admin</span>!</p>';
    expect(withMentionNames(html, names))
      .toBe('<p>Привет, <span data-mention="user" data-id="1">@Иван Соколов</span>!</p>');
  });

  test('неизвестный логин и упоминание записи не трогает', () => {
    const html = '<span data-mention="user" data-id="9">@ghost</span> <span data-mention="record" data-id="5">#5 Договор</span>';
    expect(withMentionNames(html, names)).toBe(html);
  });

  test('имя экранируется — разметка из имени не выполняется', () => {
    const html = '<span data-mention="user" data-id="2">@x</span>';
    expect(withMentionNames(html, names)).toBe('<span data-mention="user" data-id="2">@&lt;b&gt;Злой&lt;/b&gt;</span>');
  });
});

describe('withMentionNames: упоминание набрано текстом', () => {
  test('«@admin» простым текстом внутри оформления — тоже имя, адрес ссылки не трогаем', () => {
    const names = new Map([['admin', 'Иван Соколов']]);
    const html = '<p><strong>Срочно</strong> @admin, см. <a href="https://x.ru/@admin">ссылку</a></p>';
    expect(withMentionNames(html, names))
      .toBe('<p><strong>Срочно</strong> @Иван Соколов, см. <a href="https://x.ru/@admin">ссылку</a></p>');
  });
});

describe('withMentionNames: защита разметки', () => {
  const evil = new Map([['admin', '" onmouseover="alert(1)']]);

  test('«>» внутри адреса ссылки не режет тег — атрибут не трогаем', () => {
    const html = '<a href="https://x.ru/a>@admin">ссылка</a>';
    expect(withMentionNames(html, evil)).toBe(html);
  });

  test('кавычки в имени экранируются', () => {
    expect(withMentionNames('<p>@admin</p>', evil)).toBe('<p>@&quot; onmouseover=&quot;alert(1)</p>');
  });
});
