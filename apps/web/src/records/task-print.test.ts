// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RecordAction } from './record-detail';
import { printTask, taskPrintContent, taskPrintFields } from './task-print';

function comment(id: number, patch: Partial<RecordAction> = {}): RecordAction {
  return {
    id, type: 'comment', text: 'Текст ' + id, createdAt: '2026-12-11T09:00:00Z',
    channel: null, direction: null, authorId: 7, payload: null, ...patch,
  };
}

const task = {
  id: 8, actions: [comment(1, { isPinned: true }), comment(9)],
  actionsMeta: { total: 9, loaded: 2, hasMore: true, oldestId: 9 },
};
const recordPage = async () => ({ recordId: 8, content: '<p>Задача</p>', updatedAt: null, updatedBy: null });

describe('состав печатной формы задачи', () => {
  it('не читает значения скрытых, устаревших и служебных полей', () => {
    const field = (key: string, options = {}) => ({ id: 1, key, name: key, type: 'text', options });
    const format = vi.fn(() => '1 500 ₽');
    expect(taskPrintFields([
      field('Сумма'), field('Секрет', { hidden: true }), field('Архив', { retired: true }),
      field('tokensIn'), field('tokensCached'), field('checklist'),
    ], format)).toEqual([['Сумма', '1 500 ₽']]);
    expect(format).toHaveBeenCalledTimes(1);
  });

  it('догружает старые комментарии и ответы, исключает дубли закреплённых и закрытые данные', async () => {
    const recordActions = vi.fn()
      .mockResolvedValueOnce({
        actions: [comment(5), comment(6, { isHidden: true }), comment(7, { isDeleted: true }), comment(8, { type: 'email' })],
        oldestId: 5, hasMore: true,
      })
      .mockResolvedValueOnce({
        actions: [comment(1), comment(2, { parentActionId: 1 }), comment(3, { type: 'field_change' })],
        oldestId: 1, hasMore: false,
      });
    const result = await taskPrintContent(task, { recordPage, recordActions }, () => true);
    expect(recordActions.mock.calls).toEqual([[8, 9, 200], [8, 5, 200]]);
    expect(result?.description).toBe('<p>Задача</p>');
    expect(result?.comments.map((c) => c.id)).toEqual([1, 2, 5, 9]);
    expect(task.actions).toHaveLength(2);
  });

  it('при смене карточки останавливает загрузку и не возвращает форму для другой задачи', async () => {
    let current = true;
    const recordActions = vi.fn(async () => {
      current = false;
      return { actions: [comment(5)], oldestId: 5, hasMore: true };
    });
    expect(await taskPrintContent(task, { recordPage, recordActions }, () => current)).toBeNull();
    expect(recordActions).toHaveBeenCalledTimes(1);
  });

  it('не печатает неполную ленту, если сервер повторяет ту же страницу', async () => {
    const recordActions = async () => ({ actions: [], oldestId: 9, hasMore: true });
    await expect(taskPrintContent(task, { recordPage, recordActions }, () => true)).rejects.toThrow('ленту');
  });
});

describe('печать задачи из модального окна', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  function setupPrint(print: () => void) {
    const append = document.body.append.bind(document.body);
    vi.spyOn(document.body, 'append').mockImplementation((...nodes) => {
      append(...nodes);
      document.querySelector('iframe')!.contentWindow!.print = print;
    });
  }

  const data = {
    id: 8, title: '<b>Заголовок</b>', fields: [['Поле', 'Первая\nВторая <img>']] as [string, string][],
    checklist: [{ text: 'Прочитать', done: true }, { text: 'Согласовать', done: false }],
    description: '<h3>Сроки</h3><p onclick="alert(1)">До <b>пятницы</b><br>включительно</p>'
      + '<script>опасно</script><img src="/private?token=abc"><button>Меню</button>',
    comments: [
      comment(1, { text: 'Строка 1\nСтрока 2 <img> @ivan' }),
      comment(2, { payload: { html: '<a href="/file?token=abc"><i>файл</i></a><input type="text"><b>@ivan</b>' } }),
    ],
    authorOf: () => 'Анна', people: new Map([['ivan', 'Иван']]),
  };

  it('печатает отдельный документ с оформлением, без интерфейса, обработчиков и адресов', () => {
    document.body.innerHTML = '<dialog open><button>Удалить задачу</button></dialog>';
    const print = vi.fn();
    setupPrint(print);
    printTask(data);
    expect(print).toHaveBeenCalledOnce();
    const target = document.querySelector('iframe')!.contentWindow!;
    const body = target.document.body;
    expect(body.querySelector('h1')?.textContent).toBe(data.title);
    expect(body.textContent).toContain('Первая\nВторая <img>');
    expect(body.querySelector('p b')?.textContent).toBe('пятницы');
    expect(body.querySelector('br')).not.toBeNull();
    expect(body.textContent).toContain('☑ Прочитать');
    expect(body.textContent).toContain('☐ Согласовать');
    expect(body.querySelectorAll('article')).toHaveLength(2);
    expect(body.textContent).toContain('Строка 1\nСтрока 2 <img> @Иван');
    expect(body.querySelector('article i')?.textContent).toBe('файл');
    expect(body.querySelector('article b')?.textContent).toBe('@Иван');
    expect(body.querySelector('button, input, script, img, a, [onclick], [contenteditable]')).toBeNull();
    expect(body.innerHTML).not.toMatch(/token|Удалить задачу|опасно|Меню/);
    target.dispatchEvent(new Event('afterprint'));
    expect(document.querySelector('iframe')).toBeNull();
    expect(document.querySelector('dialog')?.open).toBe(true);
  });

  it('убирает печатную форму и при отказе браузера открыть печать', () => {
    setupPrint(() => { throw new Error('Печать недоступна'); });
    expect(() => printTask(data)).toThrow('Печать недоступна');
    expect(document.querySelector('iframe')).toBeNull();
  });

  it('печатает договор и другие не-задачи в чистом документе без чек-листа и шапки приложения (#512)', () => {
    document.body.innerHTML = '<nav>Верхнее меню</nav><aside>Фильтры</aside><form><textarea>Комментарий</textarea></form>';
    const print = vi.fn();
    setupPrint(print);
    printTask({
      id: 60806,
      typeName: 'Договор',
      includeChecklist: false,
      showEmptyDescription: false,
      title: 'Договор поставки №100',
      fields: [
        ['Статус', 'Действующий'],
        ['Контрагент', 'ООО «Вектор»'],
        ['Пустое поле', ''],
      ],
      description: '',
      checklist: [],
      comments: [comment(10, { text: 'Согласовано юристом' })],
      authorOf: () => 'Олег',
      people: new Map(),
    });
    expect(print).toHaveBeenCalledOnce();
    const iframe = document.querySelector('iframe')!;
    expect(iframe.title).toBe('Печатная форма: Договор');
    const doc = iframe.contentWindow!.document;
    expect(doc.title).toBe('Договор №60806');
    expect(doc.body.textContent).toContain('Договор №60806');
    expect(doc.body.textContent).toContain('Договор поставки №100');
    expect(doc.body.textContent).toContain('ООО «Вектор»');
    expect(doc.body.textContent).toContain('Согласовано юристом');
    expect(doc.body.textContent).not.toContain('Пустое поле');
    expect(doc.body.textContent).not.toContain('Чек-лист');
    expect(doc.body.textContent).not.toContain('Описание');
    expect(doc.body.textContent).not.toMatch(/Верхнее меню|Фильтры/);
    iframe.contentWindow!.dispatchEvent(new Event('afterprint'));
    expect(document.querySelector('iframe')).toBeNull();
  });
});
