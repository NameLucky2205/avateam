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
import { t } from '@/i18n';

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
    return t('Итог спринта не записан: доску закрыли без «Закрыть спринт» (например, «В архив») — ')
      + t('в скорость команды она не вошла.');
  }
  const goal = result.goalAchieved === true ? t(' Цель достигнута.')
    : result.goalAchieved === false ? t(' Цель не достигнута.') : '';
  const carried = result.carriedCards > 0
    ? t(' Незакрытых перенесено: {v0}.', { v0: result.carriedCards })
    : '';
  return t('Итог спринта: выполнено {v0} из {v1} задач, ', { v0: result.doneCards, v1: result.plannedCards })
    + t('{v0} из {v1} оч.{v2}{v3}', { v0: points(result.donePoints), v1: points(result.plannedPoints), v2: carried, v3: goal });
}

function nowLine(closing: BoardClosing, totalCards: number): string {
  if (totalCards === 0) return t('Сейчас на доске нет задач, видимых вам в выбранном срезе задач.');
  const done = Math.max(0, totalCards - closing.openCards - closing.cancelledCards);
  return t('Сейчас на доске задач: {v0} — выполнено {v1}, отменено {v2}, ', { v0: totalCards, v1: done, v2: closing.cancelledCards })
    + t('открыто {v0}.', { v0: closing.openCards });
}

/** Подписи закрытой доски. totalCards — карточки сводки (то, что видит человек). */
export function closingView(closing: BoardClosing, totalCards: number): ClosingView {
  const day = dayWithYear(closing.closedAt);
  return {
    title: day ? t('Доска закрыта {v0}', { v0: day }) : t('Доска закрыта'),
    result: resultLine(closing.result),
    now: nowLine(closing, totalCards),
  };
}
