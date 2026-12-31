import { describe, it, expect } from 'vitest';
import { renderAnswer } from './answer-format';

/**
 * Ответ ассистента — размеченный текст, а не строка со звёздочками.
 *
 * Модель отвечает markdown'ом: «1. **Создавать и редактировать задачи** — …».
 * Панель показывала это как есть, и человек читал звёздочки. Разбираем сами:
 * набор форматирования у ответа маленький и предсказуемый, а лишняя зависимость
 * ради него тянула бы в сборку парсер на десятки килобайт.
 *
 * Главное требование — безопасность: текст пришёл от модели, а модель повторяет
 * то, что прочитала в данных (в задаче, в письме, в комментарии клиента).
 * Никакого доверия: разметку строим сами, всё остальное экранируем.
 */

describe('разметка ответа', () => {
  it('делает жирным то, что модель выделила', () => {
    expect(renderAnswer('Статус: **На проверке**')).toContain('<strong>На проверке</strong>');
  });

  it('собирает нумерованный список', () => {
    const html = renderAnswer('1. Первое\n2. Второе');

    expect(html).toContain('<ol>');
    expect(html).toContain('<li>Первое</li>');
  });

  it('собирает маркированный список и из дефисов, и из звёздочек', () => {
    expect(renderAnswer('- раз\n- два')).toContain('<ul>');
    expect(renderAnswer('* раз\n* два')).toContain('<ul>');
  });

  it('показывает заголовки', () => {
    expect(renderAnswer('## Что я умею')).toContain('<h3>Что я умею</h3>');
  });

  it('показывает код моноширинным', () => {
    expect(renderAnswer('Ключ типа — `task`')).toContain('<code>task</code>');
  });

  it('не применяет жирный, курсив, URL и #id внутри inline-кода', () => {
    const html = renderAnswer('Пример `**bold** *em* https://x.test #60225` и **снаружи** #60225');
    expect(html).toContain('<code>**bold** *em* https://x.test #60225</code>');
    expect(html).toContain('<strong>снаружи</strong>');
    expect(html.match(/data-record-id="60225"/g)).toHaveLength(1);
    expect(html).not.toContain('href="https://x.test"');
  });

  it('обычный абзац остаётся абзацем', () => {
    expect(renderAnswer('В проекте 42 задачи.')).toBe('<p>В проекте 42 задачи.</p>');
  });
});

describe('ссылки на записи', () => {
  /*
   * «Задача #60225» в тексте — уже готовая ссылка: человек читает ответ и
   * открывает карточку, не переписывая номер в поиск.
   */
  it('номер записи становится ссылкой', () => {
    const html = renderAnswer('Нашёл #60225 — кружок «завершить» не работает');

    expect(html).toContain('data-record-id="60225"');
    expect(html).toContain('#60225');
  });

  it('несколько номеров подряд — несколько ссылок', () => {
    const html = renderAnswer('Смотрите #1 и #2');

    expect(html.match(/data-record-id/g)).toHaveLength(2);
  });

  /*
   * Решётка живёт и в обычном тексте: «#1 приоритет», «дом №5». Ссылкой делаем
   * только то, что похоже на номер записи: решётка и цифры, стоящие отдельным
   * словом.
   */
  it('не превращает в ссылку хвост слова', () => {
    expect(renderAnswer('канал telegram#12')).not.toContain('data-record-id');
  });
});

describe('безопасность', () => {
  /*
   * Модель пересказывает то, что прочитала в данных. Если в заголовке задачи
   * лежит <script>, он не должен исполниться в панели — это чужой ввод, а не
   * наша разметка.
   */
  it('не пропускает теги из ответа', () => {
    const html = renderAnswer('<script>alert(1)</script>');

    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
  });

  /*
   * Слово «onerror» в ответе остаться может — как текст. Недопустимо другое:
   * чтобы оно стало атрибутом живого тега, поэтому проверяем отсутствие самого
   * тега, а не подстроки.
   */
  it('не пропускает обработчики событий живыми тегами', () => {
    const html = renderAnswer('<img src=x onerror="alert(1)">');

    expect(html).not.toMatch(/<img/i);
    expect(html).toContain('&lt;img');
  });

  it('ссылку в тексте оставляет ссылкой, но безопасной', () => {
    const html = renderAnswer('Смотри https://erp.example.com/page');

    expect(html).toContain('href="https://erp.example.com/page"');
    expect(html).toContain('rel="noopener noreferrer"');
  });

  it('javascript-ссылку ссылкой не делает', () => {
    const html = renderAnswer('Открой javascript:alert(1)');

    expect(html).not.toContain('href="javascript');
  });

  it('пустой ответ не ломает разбор', () => {
    expect(renderAnswer('')).toBe('');
  });
});

describe('переход из уточняющего ответа и старой переписки', () => {
  it('открывает найденную запись внутри ERP вместо выдуманного домена', () => {
    const html = renderAnswer('Вот ссылка: https://erp.example.com/tracker/record/60225', [60225]);
    expect(html).toContain('data-record-id="60225"');
    expect(html).not.toContain('erp.example.com');
    expect(html).not.toContain('target="_blank"');
  });
  it('markdown-ссылка не создаёт вложенных ссылок', () => {
    const html = renderAnswer('[#60225](https://wrong.test/record/60225)', [60225]);
    expect(html.match(/<a /g)).toHaveLength(1);
    expect(html).toContain('data-record-id="60225"');
  });
  it('обычные внешние источники остаются доступны', () => {
    expect(renderAnswer('https://docs.test/help', [60225])).toContain('href="https://docs.test/help"');
  });
});
