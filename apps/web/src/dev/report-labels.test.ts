import { describe, expect, test } from 'vitest';
import {
  weekLoadText,
  durationLabel, effortLabel, executiveProgress, flowDuration, flowSampleNote, loadProgress, myBoardTasksHint,
  myBoardTasksTitle, nonEmptyBoards, reportBasisNote, velocityBy,
} from './report-labels';

/*
 * Жучок №166: «Время выполнения 0 ч» при 117 выполненных и «0/0 оч.» у всех
 * досок. Неизвестное — прочерк и пояснение, а не ноль.
 */
describe('длительность в отчёте', () => {
  test('неизвестное — прочерк', () => {
    expect(durationLabel(null)).toBe('—');
  });

  test('меньше часа — «< 1 ч», а не «0 ч»', () => {
    expect(durationLabel(0.01)).toBe('< 1 ч');
  });

  test('два часа видны часами — раньше округлялось до 0,0 дня', () => {
    expect(durationLabel(2 / 24)).toBe('2 ч');
  });

  test('больше суток — днями с одним знаком', () => {
    expect(durationLabel(3.24)).toBe('3,2 дн');
  });
});

describe('пояснение к метрикам потока', () => {
  // Здесь «выполненные», а не «закрытые»: отменённые в метрики потока не идут —
  // время до отмены не скорость работы (в сводке руководству «закрыто» — с ними).
  test('выполненных нет — ждём первых', () => {
    expect(flowSampleNote({ doneCount: 0, leadSamples: 0, cycleSamples: 0 }))
      .toBe('Выполненных задач на доске пока нет — время цикла и время выполнения появятся, когда первые задачи перейдут в «Готово».');
  });

  test('выполнено 117, истории нет ни у одной — честно говорим, почему прочерк', () => {
    const note = flowSampleNote({ doneCount: 117, leadSamples: 0, cycleSamples: 0 });
    expect(note).toContain('Выполнено задач: 117');
    expect(note).toContain('не показывать ноль');
  });

  test('история только у части — называем, по скольким посчитано', () => {
    expect(flowSampleNote({ doneCount: 117, leadSamples: 12, cycleSamples: 5 }))
      .toBe('Время выполнения — по 12 из 117 выполненных задач, время цикла — по 5: у остальных нет истории переходов (перенос из другой системы).');
  });

  test('история у всех — по скольким выполненным', () => {
    expect(flowSampleNote({ doneCount: 4, leadSamples: 4, cycleSamples: 4 })).toBe('Посчитано по 4 выполненным задачам.');
  });

  test('старый сервер без выборки — без пояснения', () => {
    expect(flowSampleNote({ doneCount: 5 })).toBeNull();
  });
});

describe('прогресс доски для руководства', () => {
  test('очков нет — прогресс по задачам, а не «0/0 оч.»', () => {
    expect(executiveProgress({ totalCards: 120, doneCards: 117, totalPoints: 0, donePoints: 0 }))
      .toEqual({ percent: 98, text: 'закрыто 117 из 120', byPoints: false });
  });

  test('очки ставят — прогресс по очкам и задачи рядом', () => {
    expect(executiveProgress({ totalCards: 10, doneCards: 4, totalPoints: 20, donePoints: 5 }))
      .toEqual({ percent: 25, text: '5/20 оч. · 4/10', byPoints: true });
  });

  test('пустая доска — ноль процентов без деления на ноль', () => {
    expect(executiveProgress({ totalCards: 0, doneCards: 0, totalPoints: 0, donePoints: 0 }).percent).toBe(0);
  });
});

/*
 * Жучок №166, остаток: в выборе досок отчёта и в «Идёт сейчас» стояли пустые
 * «Тестовая доска» ×4, «Тест доска», «фыв» — выбрать среди них рабочую было
 * трудно; в «Нагрузке» у каждого — «0/0 оч.», хотя очков никто не ставит.
 */
describe('пустые доски в отчётах', () => {
  const boards = [
    { id: 1, totalCount: 120, cardCount: 2 },
    { id: 43, totalCount: 0, cardCount: 0 },
    { id: 161, totalCount: 0, cardCount: 0 },
    { id: 7, cardCount: 3 },
  ];

  test('пустые не предлагаются, их число — для подписи', () => {
    expect(nonEmptyBoards(boards, (b) => b.totalCount ?? b.cardCount, null)).toEqual({
      shown: [boards[0], boards[3]], hidden: 2,
    });
  });

  test('выбранная доска остаётся в списке, даже пустая', () => {
    expect(nonEmptyBoards(boards, (b) => b.totalCount ?? b.cardCount, 43).shown.map((b) => b.id)).toEqual([1, 43, 7]);
  });
});

describe('нагрузка исполнителя без оценок', () => {
  test('очков нет — прогресс по задачам', () => {
    expect(loadProgress({ cards: 8, doneCards: 2, points: 0, donePoints: 0 }))
      .toEqual({ percent: 25, text: 'закрыто 2 из 8', byPoints: false });
  });

  test('очки ставят — по очкам и число задач', () => {
    expect(loadProgress({ cards: 4, doneCards: 1, points: 10, donePoints: 5 }))
      .toEqual({ percent: 50, text: '5/10 оч. · 4 зад.', byPoints: true });
  });

  test('старый сервер без doneCards — только число задач, без выдуманного «закрыто 0»', () => {
    expect(loadProgress({ cards: 4, points: 0, donePoints: 0 }))
      .toEqual({ percent: 0, text: '4 зад.', byPoints: false });
  });
});

describe('скорость команды без оценок', () => {
  const sprint = (donePoints: number, plannedPoints: number, doneCards: number, plannedCards: number) =>
    ({ donePoints, plannedPoints, doneCards, plannedCards });

  test('очков нет ни в одном спринте — считаем задачами, а не «0 оч.»', () => {
    const v = velocityBy([sprint(0, 0, 12, 15), sprint(0, 0, 8, 10)]);
    expect(v.unit).toBe('зад.');
    expect(v.values).toEqual([{ done: 12, planned: 15 }, { done: 8, planned: 10 }]);
  });

  test('очки ставят в каждом спринте — считаем очками', () => {
    const v = velocityBy([sprint(5, 8, 3, 4), sprint(2, 3, 2, 2)]);
    expect(v.unit).toBe('оч.');
    expect(v.values).toEqual([{ done: 5, planned: 8 }, { done: 2, planned: 3 }]);
  });

  test('очки стоят не везде — задачами: неоценённый спринт не становится «0 из 0 оч.» (GitLab #141)', () => {
    // Как на боевом 21.10.2026: «Версия 3.4.0 Альфа» без очков, 84 из 84; тестовый
    // «Разработка — спринт 1» — 3 очка, 0 из 1 задачи.
    const v = velocityBy([sprint(0, 0, 84, 84), sprint(0, 3, 0, 1)]);
    expect(v.unit).toBe('зад.');
    expect(v.values).toEqual([{ done: 84, planned: 84 }, { done: 0, planned: 1 }]);
  });
});

describe('метрики потока с размером выборки (GitLab #141)', () => {
  test('выборки нет — «нет данных (n=0)», а не ноль', () => {
    expect(flowDuration(null, 0)).toEqual({ value: 'нет данных', sample: 'n=0' });
  });

  test('выборка есть — медиана и число задач рядом', () => {
    expect(flowDuration(1.03, 47)).toEqual({ value: '1 дн', sample: 'n=47' });
  });

  test('старый сервер без выборки — только значение', () => {
    expect(flowDuration(2 / 24, undefined)).toEqual({ value: '2 ч', sample: '' });
  });
});

describe('факт и оценка без «0 ч · 0 оч.» (GitLab #141)', () => {
  test('нет учёта и оценок — так и написано', () => {
    expect(effortLabel(0, 0)).toBe('учёта нет · оценок нет');
  });

  test('есть — часы и очки', () => {
    expect(effortLabel(90, 5)).toBe('1,5 ч · 5 оч.');
  });
});

describe('«Мои задачи» Разработки подписаны как подмножество (GitLab #147)', () => {
  test('заголовок говорит «на досках», пояснение — где полный список', () => {
    expect(myBoardTasksTitle).toBe('Мои задачи на досках');
    expect(myBoardTasksHint).toContain('в разделе «Задачи»');
  });
});

describe('подпись «по каким задачам посчитано» (GitLab #361)', () => {
  const base = { slice: 'all' as const, discipline: null, tasks: 120, boardTasks: 120, meetings: 0 };
  test('все задачи — число и без лишних слов', () => {
    expect(reportBasisNote(base)).toBe('Посчитано по всем задачам доски: 120.');
  });
  test('срез и направление названы, число склоняется', () => {
    expect(reportBasisNote({ ...base, slice: 'code', tasks: 41 })).toBe('Посчитано по 41 задаче из 120 на доске: срез «с кодом».');
    expect(reportBasisNote({ ...base, slice: 'unsorted', tasks: 12 })).toBe('Посчитано по 12 задачам из 120 на доске: срез «не разобрано».');
    expect(reportBasisNote({ ...base, discipline: 'qa', tasks: 3 }, 'QA')).toBe('Посчитано по 3 задачам из 120 на доске: направление «QA».');
  });
  test('о встречах — только когда они есть', () => {
    expect(reportBasisNote({ ...base, meetings: 5 })).toContain('встреч и звонков: 5');
    expect(reportBasisNote(base)).not.toContain('встреч');
  });
});

test('недельная нагрузка больше недели — сроком, а не процентом', () => {
  expect([0, 75, 100, 156, 1250, 9338].map(weekLoadText)).toEqual(['0%', '75%', '100%', 'на 1,6 нед.', 'на 13 нед.', 'на 93 нед.']);
});
