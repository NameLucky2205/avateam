/**
 * Правила учёта времени, которые не зависят от базы: длина примечания, день
 * «не в будущем» и «не больше суток за день».
 *
 * Было (QA 19.10.2026):
 * - GitLab #84: на 26.10.2026 (через неделю) приняли три записи по 10 ч —
 *   30 ч за один день, с тостами «Записано 10 ч» и без единого вопроса.
 *   Отчёты по неделе и KPI потом считали эти часы как отработанные.
 * - GitLab #85: POST принимал примечание любой длины, а PATCH — не длиннее 500
 *   и вдобавок молча обрезал. Запись из 600 символов существовала, а
 *   исправить её было нельзя: «note: String must contain at most 500».
 *
 * Отказываем, а не спрашиваем: часы в будущем и 25-й час в сутках — не
 * спорный случай, который человек может подтвердить, а опечатка в дне или
 * числе. Сообщение говорит, что поправить.
 */
import { zonedParts, t } from '@avateam/shared';

/** Предел примечания — один на создание, правку и поле ввода (web: TIME_NOTE_MAX). */
export const MAX_TIME_NOTE = 500;

/** Больше суток за один день у одного человека не бывает. */
export const MAX_DAY_MINUTES = 24 * 60;

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

function badRequest(message: string): Error {
  return Object.assign(new Error(message), { status: 400 });
}

/** «2026-10-26» → «26.10.2026»: в сообщении человеку дата с годом. */
export function formatDay(day: string): string {
  const m = DAY.exec(day);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : day;
}

/** Минуты → «10 ч 30 мин». */
export function formatHours(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (!h) return `${m} мин`;
  return m ? `${h} ч ${m} мин` : `${h} ч`;
}

/** Сегодняшний день в поясе строкой YYYY-MM-DD. */
export function zonedToday(now: Date, timeZone: string): string {
  const p = zonedParts(now, timeZone);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

/** Примечание: пустое — пустая строка; длиннее предела — 400, а не молчаливая обрезка. */
export function validateTimeNote(note: string | null | undefined): string {
  const text = (note ?? '').trim();
  if (text.length > MAX_TIME_NOTE) {
    throw badRequest(t('Примечание к времени — не длиннее {v0} символов, сейчас {v1}. Сократите его.', { v0: MAX_TIME_NOTE, v1: text.length }));
  }
  return text;
}

/** День не позже сегодняшнего: время записывают за сделанное, а не вперёд. */
export function assertNotFutureDay(day: string, today: string): void {
  // Строки YYYY-MM-DD сравниваются как даты.
  if (day > today) {
    throw badRequest(t('Нельзя записать время на {v0} — этот день ещё не наступил. Укажите сегодняшний или прошедший день.', { v0: formatDay(day) }));
  }
}

/**
 * Сумма за день вместе с новой записью — не больше суток.
 * already — уже записано этому человеку за день (без правимой записи).
 */
export function assertDayTotal(already: number, adding: number, day: string): void {
  const total = already + adding;
  if (total <= MAX_DAY_MINUTES) return;
  const left = Math.max(0, MAX_DAY_MINUTES - already);
  throw badRequest(
    `За ${formatDay(day)} уже записано ${formatHours(already)}; с этой записью было бы ${formatHours(total)} — больше суток. `
    + (left > 0 ? `Можно добавить не больше ${formatHours(left)} или выбрать другой день.` : 'Выберите другой день.'),
  );
}
