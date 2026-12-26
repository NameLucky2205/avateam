/*
 * Числа отчётов «Разработки» — словами, которые не врут.
 *
 * Жучок №166 (QA, 17.10.2026): «Время выполнения 0 ч» при 117 выполненных —
 * ноль был утверждением «задачи закрываются мгновенно», а на деле у задач
 * просто не было истории переходов. «0/0 оч.» у всех досок «Руководству» —
 * оценок в очках никто не ставит, и полоса прогресса всегда пустая.
 * Неизвестное — прочерк и пояснение, а не ноль (docs/agent/consistency.md).
 *
 * Чистые функции без Vue: проверяются тестами (report-labels.test.ts).
 */

import { pluralRu } from '../lib/format';

const HOURS_PER_DAY = 24;

/** Длительность в днях — человеку: «< 1 ч», «5 ч», «3,2 дн», неизвестное — «—». */
export function durationLabel(days: number | null): string {
  if (days == null) return '—';
  const hours = days * HOURS_PER_DAY;
  if (hours < 1) return '< 1 ч';
  if (days < 1) return `${Math.round(hours)} ч`;
  return `${(Math.round(days * 10) / 10).toLocaleString('ru-RU')} дн`;
}

export interface FlowSample {
  doneCount: number;
  /** Старый сервер полей выборки не шлёт — тогда пояснения о выборке нет. */
  leadSamples?: number;
  cycleSamples?: number;
}

/**
 * Пояснение под метриками потока: по скольким задачам посчитано и почему не по всем.
 *
 * Слово — «выполненные», а не «закрытые»: отменённые в метрики потока не идут
 * (время до отмены — не скорость работы), а в сводке руководству «закрыто»
 * считается вместе с ними. Одно слово на два разных числа сбивало бы с толку.
 */
export function flowSampleNote(flow: FlowSample): string | null {
  if (flow.doneCount === 0) {
    return 'Выполненных задач на доске пока нет — время цикла и время выполнения появятся, '
      + 'когда первые задачи перейдут в «Готово».';
  }
  if (flow.leadSamples == null) return null;
  if (flow.leadSamples === 0) {
    return `Выполнено задач: ${flow.doneCount}, но ни у одной нет истории переходов — их перенесли `
      + 'из другой системы уже закрытыми или закрыли сразу при создании. Время не считаем, чтобы не показывать ноль.';
  }
  if (flow.leadSamples < flow.doneCount) {
    return `Время выполнения — по ${flow.leadSamples} из ${flow.doneCount} выполненных задач, время цикла — по `
      + `${flow.cycleSamples ?? 0}: у остальных нет истории переходов (перенос из другой системы).`;
  }
  return `Посчитано по ${flow.leadSamples} выполненным задачам.`;
}

export interface ExecutiveRow {
  totalCards: number;
  doneCards: number;
  totalPoints: number;
  donePoints: number;
}

/**
 * Прогресс доски для руководства: по очкам, если их ставят, иначе по задачам.
 *
 * «0/0 оч.» у каждой доски ничего не говорило — оценок в очках нет нигде, а
 * задач закрыто сотни.
 */
export function executiveProgress(b: ExecutiveRow): { percent: number; text: string; byPoints: boolean } {
  const byPoints = b.totalPoints > 0;
  const done = byPoints ? b.donePoints : b.doneCards;
  const total = byPoints ? b.totalPoints : b.totalCards;
  const percent = total > 0 ? Math.round((done / total) * 100) : 0;
  const text = byPoints
    ? `${b.donePoints}/${b.totalPoints} оч. · ${b.doneCards}/${b.totalCards}`
    : `закрыто ${b.doneCards} из ${b.totalCards}`;
  return { percent, text, byPoints };
}

/**
 * Доски для выбора в отчётах: без пустых.
 *
 * В выборе стояли «Тестовая доска» ×4, «Тест доска», «фыв» — ни одной
 * карточки, а рабочую среди них приходилось искать (жучок №166). Пустую доску
 * не предлагаем; выбранную оставляем, чтобы кнопка не пропала из-под руки.
 * hidden — сколько скрыто, для подписи «пустых досок скрыто: N».
 */
export function nonEmptyBoards<T extends { id: number }>(
  boards: readonly T[], countOf: (b: T) => number | undefined, selectedId: number | null,
): { shown: T[]; hidden: number } {
  const shown = boards.filter((b) => (countOf(b) ?? 0) > 0 || b.id === selectedId);
  return { shown, hidden: boards.length - shown.length };
}

export interface LoadRow {
  cards: number;
  /** Старый сервер не шлёт — тогда прогресса по задачам нет. */
  doneCards?: number;
  points: number;
  donePoints: number;
}

/**
 * Недельная нагрузка словами. До полной недели — процент; больше — на сколько недель хватит
 * открытых задач: «9338%» ничего не говорит, «на 93 нед.» — говорит.
 */
export function weekLoadText(pct: number): string {
  if (pct <= 100) return `${pct}%`;
  const weeks = pct / 100;
  return `на ${weeks < 10 ? String(Math.round(weeks * 10) / 10).replace('.', ',') : Math.round(weeks)} нед.`;
}

/**
 * Прогресс исполнителя в «Нагрузке»: по очкам, если их ставят, иначе по задачам.
 * «0/0 оч.» у каждого ничего не говорило — оценок в очках нет нигде.
 */
export function loadProgress(p: LoadRow): { percent: number; text: string; byPoints: boolean } {
  if (p.points > 0) {
    return {
      percent: Math.round((p.donePoints / p.points) * 100),
      text: `${p.donePoints}/${p.points} оч. · ${p.cards} зад.`,
      byPoints: true,
    };
  }
  if (p.doneCards == null) return { percent: 0, text: `${p.cards} зад.`, byPoints: false };
  const percent = p.cards > 0 ? Math.round((p.doneCards / p.cards) * 100) : 0;
  return { percent, text: `закрыто ${p.doneCards} из ${p.cards}`, byPoints: false };
}

export interface SprintResultLike {
  donePoints: number;
  plannedPoints: number;
  doneCards: number;
  plannedCards: number;
}

/**
 * Скорость команды: в очках, если их ставили в КАЖДОМ спринте, иначе в задачах.
 * «В среднем 0 оч. за спринт» и нулевые столбики при сотнях закрытых задач
 * говорили «команда ничего не делает» — а очков просто никто не ставит (жучок №166).
 *
 * Было «хоть в одном» (GitLab #141, боевой 21.10.2026): у тестового «Разработка —
 * спринт 1» (11.08.2026) стояло 3 очка, и вся шкала перешла на очки — «Версия
 * 3.4.0 Альфа» с 84 закрытыми задачами из 84 получила столбик «0 из 0 оч.».
 * Одна шкала на все столбики, и у неоценённого спринта она обязана быть задачами.
 */
export function velocityBy(results: readonly SprintResultLike[]): {
  unit: 'оч.' | 'зад.'; values: Array<{ done: number; planned: number }>;
} {
  const byPoints = results.length > 0 && results.every((r) => r.plannedPoints > 0);
  return {
    unit: byPoints ? 'оч.' : 'зад.',
    values: results.map((r) => (byPoints
      ? { done: r.donePoints, planned: r.plannedPoints }
      : { done: r.doneCards, planned: r.plannedCards })),
  };
}

/**
 * Метрика потока с размером выборки: «нет данных (n=0)», а не ноль и не голый прочерк.
 *
 * GitLab #141: «lead/cycle time = 0» — по экрану нельзя было понять, посчитано
 * ли время по сотне задач или его нет ни у одной. Число задач в выборке пишем
 * рядом с медианой. Старый сервер выборку не шлёт — тогда только значение.
 */
export function flowDuration(days: number | null, samples: number | undefined): { value: string; sample: string } {
  if (samples === 0 || (samples == null && days == null)) return { value: 'нет данных', sample: 'n=0' };
  return { value: durationLabel(days), sample: samples == null ? '' : `n=${samples}` };
}

/**
 * «Факт и оценка» без утверждения «0 ч»: время никто не учитывал — так и пишем.
 *
 * На боевом учёт времени есть у 296 записей из 58 тыс., оценки — у 8 карточек
 * из 5 230 (21.10.2026). «0 ч · 0 оч.» читалось как «на доске никто не работал».
 */
export function effortLabel(factMinutes: number, estimatePoints: number): string {
  const one = (n: number): string => (Math.round(n * 10) / 10).toLocaleString('ru-RU');
  const fact = factMinutes > 0 ? `${one(factMinutes / 60)} ч` : 'учёта нет';
  const estimate = estimatePoints > 0 ? `${one(estimatePoints)} оч.` : 'оценок нет';
  return `${fact} · ${estimate}`;
}

/*
 * «Мои задачи» Разработки — подмножество «Задачи → Мои» (GitLab #147).
 *
 * Тот же исполнитель и то же «открыта», но только задачи на досках
 * (docs/agent/domain.md). У владельца на боевом 21.10.2026 — 62 против 508:
 * без явного заголовка это выглядело как два разных списка «моих задач».
 */
export const myBoardTasksTitle = 'Мои задачи на досках';
export const myBoardTasksHint = 'все ваши задачи, в том числе вне досок, — в разделе «Задачи»';

// ── Срез отчётов по коду и направлению (GitLab #361) ─────────────────────────

export const REPORT_SLICE_OPTIONS: ReadonlyArray<{ value: 'all' | 'code' | 'nocode' | 'unsorted'; label: string; hint: string }> = [
  { value: 'all', label: 'Все задачи', hint: 'Все задачи доски' },
  { value: 'code', label: 'С кодом', hint: 'Есть связь с кодом (ветка, коммит, MR) или направление — код' },
  { value: 'nocode', label: 'Без кода', hint: 'Связи с кодом нет, направление — дизайн, контент, управление, документация' },
  { value: 'unsorted', label: 'Не разобрано', hint: 'Нет ни связи с кодом, ни направления' },
];

export interface BasisLike {
  slice: 'all' | 'code' | 'nocode' | 'unsorted';
  discipline: string | null;
  tasks: number;
  boardTasks: number;
  meetings: number;
}

/**
 * Подпись «по каким задачам посчитано». Всегда называет число задач и срез;
 * о встречах говорит, только когда они есть: их считает нагрузка, но не скорость.
 */
export function reportBasisNote(basis: BasisLike, disciplineName: string | null = null): string {
  const tasks = `${basis.tasks} ${pluralRu(basis.tasks, 'задаче', 'задачам', 'задачам')}`;
  const sliceLabel = REPORT_SLICE_OPTIONS.find((o) => o.value === basis.slice)?.label.toLowerCase() ?? '';
  const parts: string[] = [];
  if (basis.slice !== 'all') parts.push(`срез «${sliceLabel}»`);
  if (basis.discipline) parts.push(`направление «${disciplineName ?? basis.discipline}»`);
  let text = parts.length
    ? `Посчитано по ${tasks} из ${basis.boardTasks} на доске: ${parts.join(', ')}.`
    : `Посчитано по всем задачам доски: ${basis.tasks}.`;
  if (basis.meetings > 0) {
    text += ` Из них встреч и звонков: ${basis.meetings} — в нагрузке и рисках они есть, во время цикла и выполнения не входят.`;
  }
  return text;
}
