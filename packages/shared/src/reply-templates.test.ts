import { describe, expect, it } from 'vitest';
import { fillReplyTemplate, parseReplyTemplates } from './reply-templates';

describe('fillReplyTemplate — шаблон ответа клиенту', () => {
  const ctx = { clientName: 'Иван Петров', ticketNumber: 60620, operatorName: 'Анна' };

  it('подставляет имя клиента, номер обращения и оператора', () => {
    expect(fillReplyTemplate('Здравствуйте, {{клиент}}! Обращение №{{номер}} принято. {{оператор}}', ctx))
      .toBe('Здравствуйте, Иван Петров! Обращение №60620 принято. Анна');
  });

  it('неизвестное и пустое — убирается, а не остаётся скобками у клиента', () => {
    expect(fillReplyTemplate('Добрый день, {{клиент}}.{{что-то}}', { ...ctx, clientName: null })).toBe('Добрый день, .');
  });
});

describe('parseReplyTemplates — настройка из хранилища', () => {
  it('отбрасывает мусор, обрезает длину, ограничивает количество', () => {
    const list = parseReplyTemplates([
      { id: 'a', title: ' Приветствие ', text: 'Здравствуйте' }, { title: '', text: 'x' }, 'мусор', null,
      { id: 'b', title: 'Длинный', text: 'я'.repeat(5000) },
    ]);
    expect(list.map((t) => t.title)).toEqual(['Приветствие', 'Длинный']);
    expect(list[1]!.text.length).toBe(4000);
    expect(parseReplyTemplates(Array.from({ length: 80 }, (_, i) => ({ title: `t${i}`, text: 'x' })))).toHaveLength(50);
    expect(parseReplyTemplates({})).toEqual([]);
  });
});
