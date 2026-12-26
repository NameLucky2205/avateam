// Слова и цвета экрана «Отчёты» (GitLab #396). Числа считает сервер, здесь — как их назвать:
// единица, сравнение «было», чем объяснить узкое место. Чистые функции, тесты рядом.
import type { ReportMain, ReportPeriod, ReportRelease, ReportSpeed, ReportStep, ReportStepKey, ReportTaskDays } from '../api/dev-reports';
import { ddmm, points, pointsText, tasksText } from './backlog-rows';
import type { DevTone } from './dev-tones';
import { t as tr, tp } from '@/i18n';

/** Задачи под числом: заголовок панели, номера и — где есть — дни каждой. */
export interface ReportPick {
  title: string;
  ids: number[];
  days?: ReadonlyMap<number, number>;
  daysHint?: string;
  /** Сколько их на самом деле, если список короче. */
  total?: number;
}

export const daysText = (n: number): string => {
  const whole = Math.round(n * 10) / 10;
  return `${points(n)} ${Number.isInteger(whole) ? tp(whole, ['день', 'дня', 'дней'], ['day', 'days']) : tr('дня')}`;
};
/** Среднее меньше двух с половиной часов — не «0 дней». */
export const shortDays = (n: number): string => (n < 0.1 ? '< 0,1' : points(n));
const times = (n: number): string => `${n} ${tp(n, ['раз', 'раза', 'раз'], ['time', 'times'])}`;

// --- Спринты и недели ---

export function periodWord(mode: ReportMain['mode'], n: number): string {
  return mode === 'sprints'
    ? tp(n, ['спринт', 'спринта', 'спринтов'], ['sprint', 'sprints'])
    : tp(n, ['неделя', 'недели', 'недель'], ['week', 'weeks']);
}
/** «последние 6 спринтов», «последний спринт». */
export function spanText(mode: ReportMain['mode'], n: number): string {
  if (n === 1) return mode === 'sprints' ? tr('последний спринт') : tr('последняя неделя');
  return tr('последние {v0} {v1}', { v0: n, v1: periodWord(mode, n) });
}
/** Под столбиком места мало: у «Спринт 24» оставляем номер, у недели — её понедельник. */
export function periodLabel(p: Pick<ReportPeriod, 'name' | 'startsOn'>): string {
  if (p.name == null) return p.startsOn ? ddmm(p.startsOn) : '';
  return /^спринт\s+(\d+)$/i.exec(p.name.trim())?.[1] ?? p.name;
}
export function periodTitle(p: Pick<ReportPeriod, 'name' | 'startsOn' | 'endsOn'>): string {
  const dates = p.startsOn && p.endsOn ? `${ddmm(p.startsOn)}–${ddmm(p.endsOn)}` : '';
  return p.name == null ? tr('Неделя {v0}', { v0: dates }) : dates ? `${p.name}, ${dates}` : p.name;
}

// --- Скорость ---

export const speedValue = (n: number, unit: ReportSpeed['unit']): string => {
  if (unit === 'points') return pointsText(n);
  const whole = Math.round(n * 10) / 10;
  return Number.isInteger(whole) ? tasksText(whole) : tr('{v0} задачи', { v0: points(n) });
};

/** Почему скорость в задачах. null — считаем очками, объяснять нечего. */
export function speedNote(speed: ReportSpeed): string | null {
  if (speed.unit === 'points') return null;
  return speed.estimated === 'none'
    ? tr('Считаем задачами: оценок в очках у сделанного нет.')
    : tr('Считаем задачами: оценки стоят у меньшей части сделанного, и очки сравнивать нельзя.');
}

export function paceText(main: ReportMain): string | null {
  const current = main.periods.filter((p) => p.state === 'active');
  if (main.speed?.pace == null || current.length !== 1 || !current[0]!.endsOn) return null;
  const name = /^\d+$/.test(periodLabel(current[0]!)) ? tr('Спринт {v0}', { v0: periodLabel(current[0]!) }) : `«${current[0]!.name}»`;
  return tr('{v0} закончится {v1}, по темпу выйдет около {v2}.', { v0: name, v1: ddmm(current[0]!.endsOn), v2: points(main.speed.pace) });
}

// --- Столбики ---

export interface ReportBar { key: string; label: string; title: string; value: number; tone: 'good' | 'over' | 'current'; ids: number[] }

export function speedBars(main: ReportMain): ReportBar[] {
  return main.periods.map((p) => ({
    key: p.key, label: periodLabel(p), title: periodTitle(p), value: p.value ?? 0, tone: p.state === 'active' ? 'current' : 'good', ids: p.doneIds,
  }));
}
export function returnBars(main: ReportMain): ReportBar[] {
  return main.periods.map((p) => ({
    key: p.key, label: periodLabel(p), title: periodTitle(p), value: p.returns, ids: p.returnedIds,
    tone: p.state === 'active' ? 'current' : p.returns > main.returns.goal ? 'over' : 'good',
  }));
}
export function deliveryBars(main: ReportMain): ReportBar[] {
  return main.periods.map((p) => ({
    key: p.key, label: periodLabel(p), title: periodTitle(p), value: p.deliveredIds.length, tone: p.state === 'active' ? 'current' : 'good', ids: p.deliveredIds,
  }));
}

// --- Релиз ---

export const releaseName = (r: Pick<ReportRelease, 'name' | 'version'>): string => r.version ?? r.name;
/** «24.01», а если год не нынешний — с годом: в декабре прогноз обычно уже следующего года. */
export function forecastDay(iso: string, now: Date = new Date()): string {
  const year = iso.slice(0, 4);
  const months = (Number(year) - now.getFullYear()) * 12 + Number(iso.slice(5, 7)) - 1 - now.getMonth();
  return months > 6 || months < 0 ? `${ddmm(iso)}.${year}` : ddmm(iso);
}
const dayNumber = (iso: string): number => Date.parse(`${iso}T00:00:00Z`) / 86_400_000;

/** Успеваем ли к сроку: по дате, которая сбывается в 85 случаях из 100. */
export function releaseVerdict(r: ReportRelease): { tone: DevTone; label: string; spare: string } | null {
  if (!r.endsOn || !r.p85) return null;
  const spare = dayNumber(r.endsOn) - dayNumber(r.p85);
  const late = `${-spare} ${tp(-spare, ['день', 'дня', 'дней'], ['day', 'days'])}`;
  if (spare >= 0) return { tone: 'success', label: tr('срок, успеваем'), spare: spare ? tr('запас {v0} {v1}', { v0: spare, v1: tp(spare, ['день', 'дня', 'дней'], ['day', 'days']) }) : tr('без запаса') };
  if (r.p50 && r.p50 <= r.endsOn) return { tone: 'warning', label: tr('срок впритык'), spare: tr('можем опоздать на {v0}', { v0: late }) };
  return { tone: 'danger', label: tr('срок, не успеваем'), spare: tr('позже срока на {v0}', { v0: late }) };
}
/** Почему прогноза нет; null — он есть. */
export function noForecast(r: ReportRelease): string | null {
  if (r.p85) return null;
  if (r.total === 0) return tr('В релизе пока нет задач — прогнозировать нечего.');
  if (r.historyWeeks < r.minWeeks) {
    return tr('Для прогноза нужна история закрытых задач за {v0} недель, а есть за {v1}.', { v0: r.minWeeks, v1: r.historyWeeks });
  }
  return r.weeklyThroughput === 0
    ? tr('За последние 12 недель продукт не закрыл ни одной задачи — темпа для прогноза нет.')
    : tr('При нынешнем темпе релиз займёт больше двух лет — дату не называем.');
}

// --- Путь задачи ---

export function stepName(key: ReportStepKey, mode: ReportMain['mode']): string {
  switch (key) {
    case 'triage': return tr('Разбор');
    case 'backlog': return mode === 'sprints' ? tr('Бэклог → спринт') : tr('Бэклог → работа');
    case 'work': return tr('В работе');
    case 'review': return tr('Проверка и ревью');
    default: return tr('Тест → прод');
  }
}

export function stepMark(step: ReportStep, bottleneck: ReportStepKey | null): { tone: DevTone; label: string } {
  if (step.key === bottleneck) return { tone: 'warning', label: tr('узкое место') };
  if (step.avgDays == null) return { tone: 'neutral', label: tr('нет данных') };
  if (step.normDays == null) return { tone: 'neutral', label: tr('ожидаемо') };
  return step.avgDays <= step.normDays ? { tone: 'neutral', label: tr('норма') } : { tone: 'amber', label: tr('дольше цели') };
}

export interface StepReason {
  /** Слова до ссылок. */
  text: string;
  /** Самая давняя задача шага, если она стоит дольше цели. */
  longest: { id: number; key: string; title: string; text: string } | null;
}

/** Почему столько: сначала цель и причина, затем задача, которая стоит дольше всех. */
export function stepReason(step: ReportStep, main: ReportMain): StepReason {
  const over = step.avgDays != null && step.normDays != null && step.avgDays > step.normDays;
  const first = step.standingTasks[0];
  const task = first && main.longest.find((t) => t.id === first.id);
  const longest = first && task && first.days > (step.normDays ?? Infinity)
    ? { ...task, text: tr('ждёт уже {v0}', { v0: daysText(Math.floor(first.days)) }) } : null;
  const goal = over ? tr('цель — {v0}', { v0: daysText(step.normDays!) }) : '';
  const why = (): string => {
    switch (step.key) {
      case 'triage': return step.avgDays == null ? tr('за это время ничего не разбирали') : '';
      case 'backlog': return step.avgDays == null ? tr('из бэклога пока ничего не брали') : tr('ждёт следующего планирования');
      case 'work': return '';
      case 'review': return main.returns.total > 0 && over ? tr('{v0} возвращали', { v0: times(main.returns.total) }) : '';
      default:
        if (!main.deliveries.tracked) return tr('выкладок на прод не видно');
        return main.deliveries.times ? tr('на прод выкладывали {v0}', { v0: times(main.deliveries.times) }) : tr('на прод не выкладывали');
    }
  };
  const passed = step.avgDays == null || step.key === 'backlog' ? '' : tr('по {v0} {v1}', { v0: step.passed.length, v1: tp(step.passed.length, ['задаче', 'задачам', 'задачам'], ['task', 'tasks']) });
  const parts = [goal, why()].filter(Boolean);
  if (passed && !why()) parts.push(passed);
  if (!parts.length) parts.push(tr('за это время шаг никто не прошёл'));
  return { text: parts.join(' · '), longest };
}

/** Одной строкой над таблицей: где застревает работа. */
export function bottleneckText(main: ReportMain): string {
  const step = main.path.steps.find((s) => s.key === main.path.bottleneck);
  if (step) return tr('Узкое место — «{v0}»: {v1} {v2} при цели {v3}.', { v0: stepName(step.key, main.mode), v1: shortDays(step.avgDays!), v2: Number.isInteger(step.avgDays) ? tp(step.avgDays!, ['день', 'дня', 'дней'], ['day', 'days']) : tr('дня'), v3: points(step.normDays!) });
  return main.path.steps.some((s) => s.normDays != null && s.avgDays != null)
    ? tr('Узкого места не видно: ни один шаг заметно не дольше своей цели.')
    : tr('Узкое место назовём, когда задачи пройдут несколько шагов.');
}

const daysMap = (list: readonly ReportTaskDays[]): Map<number, number> => new Map(list.map((t) => [t.id, t.days]));

export function passedPick(step: ReportStep, main: ReportMain): ReportPick {
  return { title: tr('{v0}: прошли шаг', { v0: stepName(step.key, main.mode) }), ids: step.passed.map((t) => t.id), days: daysMap(step.passed), daysHint: tr('на шаге') };
}
export function standingPick(step: ReportStep, main: ReportMain): ReportPick {
  return {
    title: tr('{v0}: стоят сейчас', { v0: stepName(step.key, main.mode) }), ids: step.standingTasks.map((t) => t.id), days: daysMap(step.standingTasks),
    daysHint: tr('ждёт'), total: step.standing,
  };
}
export function cyclePick(main: ReportMain): ReportPick {
  const { cycle } = main.path;
  return { title: cycle.toProd ? tr('От «в работе» до прода') : tr('От «в работе» до «Готово»'), ids: cycle.tasks.map((t) => t.id), days: daysMap(cycle.tasks), daysHint: tr('всего') };
}

export function donePick(main: ReportMain): ReportPick {
  const closed = main.periods.filter((p) => p.state === 'closed');
  return { title: tr('Сделано за {v0} {v1}', { v0: closed.length, v1: periodWord(main.mode, closed.length) }), ids: [...new Set(closed.flatMap((p) => p.doneIds))] };
}

/** Считать совсем не по чему: ни закрытых, ни возвратов, ни времени на шагах, ни релиза. */
export function isEmptyReport(main: ReportMain): boolean {
  return !main.release && main.periods.every((p) => !p.doneIds.length && !p.returns && !p.deliveredIds.length)
    && main.path.steps.every((s) => !s.passed.length && !s.standing);
}
