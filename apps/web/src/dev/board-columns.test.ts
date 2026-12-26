// Проверка соответствия названия и значения колонки доски (GitLab #408) + базовые утилиты.
import { describe, expect, it } from 'vitest';
import {
  columnStageMismatch,
  inferColumnStage,
  parseWipLimit,
  shiftColumn,
} from './board-columns';

describe('inferColumnStage и columnStageMismatch (#408)', () => {
  it.each([
    ['Бэклог', 'backlog'],
    ['К работе', 'backlog'],
    ['Готово к работе', 'backlog'],
    ['Готово к спринту', 'backlog'],
    ['К разработке', 'backlog'],
    ['Очередь', 'backlog'],
    ['To-Do', 'backlog'],
    ['Ready', 'backlog'],
    ['Ready for dev', 'backlog'],
    ['Ready for sprint', 'backlog'],
    ['Входящие', 'backlog'],
    ['В работе', 'active'],
    ['В процессе', 'active'],
    ['Делаем', 'active'],
    ['Разработка', 'active'],
    ['In Progress', 'active'],
    ['Ожидание', 'waiting'],
    ['Ждём ответа', 'waiting'],
    ['На паузе', 'waiting'],
    ['Заблокировано', 'waiting'],
    ['On Hold', 'waiting'],
    ['На проверке', 'review'],
    ['Готово к проверке', 'review'],
    ['Готово к тестированию', 'review'],
    ['Ready for QA', 'review'],
    ['На ретест', 'review'],
    ['Код-ревью', 'review'],
    ['QA / Тестирование', 'review'],
    ['Готово', 'done'],
    ['Готово!', 'done'],
    ['Выполнено', 'done'],
    ['Завершено', 'done'],
    ['Закрыто', 'done'],
    ['В проде', 'done'],
    ['Done', 'done'],
    ['Отменено', 'cancelled'],
    ['Отклонено', 'cancelled'],
    ['Не будем делать', 'cancelled'],
    ['Архив', 'cancelled'],
    ["Won't do", 'cancelled'],
  ] as const)('распознаёт «%s» как стадию %s', (name, expected) => {
    expect(inferColumnStage(name)).toBe(expected);
  });

  it.each([
    '',
    '   ',
    'Дизайн',
    'Бэкенд',
    'Фронтенд',
    'Этап 2',
    'Вне плана',
    'Автотесты',
    'Блок платежей',
    'Готово к релизу',
    'Готово к выкладке',
    'Ready for release',
    'Ready for deploy',
    'Ready for prod',
    'Ready to ship',
    'Спринт 14',
    'Обратная связь',
  ])('не даёт ложного срабатывания для нейтрального названия «%s»', (name) => {
    expect(inferColumnStage(name)).toBeNull();
    expect(columnStageMismatch(name, 'active')).toBeNull();
  });

  it('возвращает предупреждение только когда название спорит с выбранной стадией', () => {
    expect(columnStageMismatch('Готово', 'done')).toBeNull();
    expect(columnStageMismatch('Готово к проверке', 'review')).toBeNull();

    const mismatch = columnStageMismatch('Готово', 'active');
    expect(mismatch).toEqual({
      expected: 'done',
      expectedLabel: 'Готово',
      actualLabel: 'В работе',
      message: 'Название похоже на «Готово», а значение колонки — «В работе»',
    });

    const reviewMismatch = columnStageMismatch('Готово к тестированию', 'done');
    expect(reviewMismatch).toMatchObject({
      expected: 'review',
      expectedLabel: 'На проверке',
      actualLabel: 'Готово',
    });
  });

  it('parseWipLimit и shiftColumn сохраняют прежнее поведение', () => {
    expect(parseWipLimit('')).toBeNull();
    expect(parseWipLimit('  ')).toBeNull();
    expect(parseWipLimit('3')).toBe(3);
    expect(parseWipLimit('0')).toBeUndefined();
    expect(parseWipLimit('1.5')).toBeUndefined();

    expect(shiftColumn([1, 2, 3], 2, -1)).toEqual([2, 1, 3]);
    expect(shiftColumn([1, 2, 3], 1, -1)).toBeNull();
    expect(shiftColumn([1, 2, 3], 3, 1)).toBeNull();
  });
});
