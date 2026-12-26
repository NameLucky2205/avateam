/**
 * Подписи закрытой доски: чем закончилась и что на ней сейчас (GitLab #139).
 *
 * Было: у закрытой доски одна строка «Спринт закрыт — итог зафиксирован и в
 * скорость команды уже вошёл». Она врала дважды: у досок, отправленных «В
 * архив» (15 релизных досок 21.10.2026), итог не записывается вовсе, а сам
 * итог и перенос незакрытых на экран не выводились — доска со 103 задачами
 * выглядела пустой. Теперь подпись строится из сводки сервера.
 *
 * Чистые функции без Vue — проверяются тестами (board-closing.test.ts).
 */
import type { BoardClosing } from '../api';
import { dayWithYear } from './dev-dates';

export interface ClosingView {
  /** «Доска закрыта 21 окт. 2026 г.» */
  title: string;
  /** Итог из снимка «Закрыть спринт» или объяснение, почему его нет. */
  result: string;
  /** Что на доске сейчас — числа, а не «пусто». */
  now: string;
}

const points = (n: number): string => `${Math.round(n * 10) / 10}`;

function resultLine(result: BoardClosing['result']): string {
  if (!result) {
    return 'Итог спринта не записан: доску закрыли без «Закрыть спринт» (например, «В архив») — '
      + 'в скорость команды она не вошла.';
  }
  const goal = result.goalAchieved === true ? ' Цель достигнута.'
    : result.goalAchieved === false ? ' Цель не достигнута.' : '';
  const carried = result.carriedCards > 0
    ? ` Незакрытых перенесено: ${result.carriedCards}.`
    : '';
  return `Итог спринта: выполнено ${result.doneCards} из ${result.plannedCards} задач, `
    + `${points(result.donePoints)} из ${points(result.plannedPoints)} оч.${carried}${goal}`;
}

function nowLine(closing: BoardClosing, totalCards: number): string {
  if (totalCards === 0) return 'Сейчас на доске нет задач, видимых вам в выбранном срезе задач.';
  const done = Math.max(0, totalCards - closing.openCards - closing.cancelledCards);
  return `Сейчас на доске задач: ${totalCards} — выполнено ${done}, отменено ${closing.cancelledCards}, `
    + `открыто ${closing.openCards}.`;
}

/** Подписи закрытой доски. totalCards — карточки сводки (то, что видит человек). */
export function closingView(closing: BoardClosing, totalCards: number): ClosingView {
  const day = dayWithYear(closing.closedAt);
  return {
    title: day ? `Доска закрыта ${day}` : 'Доска закрыта',
    result: resultLine(closing.result),
    now: nowLine(closing, totalCards),
  };
}
