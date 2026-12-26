// Карточка релиза (GitLab #392): группы задач, ход, прогноз по темпу, выкладка и изменения
// после старта. Чистые правила, данные — по задачам, доступным смотрящему.
import type { ReleaseCard, ReleaseGoneTask, ReleaseTask, ReleaseTasks } from '../api/dev-product-releases';
import { ddmm, ofPoints, points, pointsText, tasksText } from './backlog-rows';
import type { DevTone } from './dev-tones';
import { intakeType, plural } from './intake-rows';
import { daysText, forecastBest, forecastDay, forecastGap, shortDay } from './release-list';

const DAY_MS = 86_400_000;
/** С какой доли оценённых задач ход считаем в очках: иначе неоценённая работа из хода выпала бы. */
const POINTS_SHARE = 0.8;

export type ReleaseGroupKey = 'plan' | 'carried' | 'extra' | 'found';
export type ReleaseFilter = 'all' | ReleaseGroupKey | 'returns';
export interface ReleaseGroup { key: ReleaseGroupKey; title: string; summary: string; note: string; tasks: ReleaseTask[] }

const isBug = (t: ReleaseTask): boolean => t.foundIn !== null || intakeType(t.labels)?.tone === 'bug';

/**
 * Откуда задача в релизе. Перенос важнее плана: и у нового релиза видно, что тянется из
 * прошлого. До запуска плана ещё нет, поэтому всё остальное — просто состав.
 */
export function groupOf(t: ReleaseTask, started: boolean): ReleaseGroupKey {
  if (t.carriedFrom) return 'carried';
  if (!started || t.planned) return 'plan';
  return isBug(t) ? 'found' : 'extra';
}

/** Открытые сверху, среди них первыми — те, что возвращали и что ближе к готовности. */
const STAGE: Readonly<Record<string, number>> = { review: 0, in_progress: 1 };
const byAttention = (a: ReleaseTask, b: ReleaseTask): number =>
  Number(a.closed) - Number(b.closed) || Number(b.returns > 0) - Number(a.returns > 0)
  || (STAGE[a.statusKey ?? ''] ?? 2) - (STAGE[b.statusKey ?? ''] ?? 2) || a.id - b.id;

const carriedNames = (tasks: readonly ReleaseTask[]): string[] =>
  [...new Set(tasks.flatMap((t) => (t.carriedFrom?.name ? [t.carriedFrom.name] : [])))];
const closedText = (n: number): string => `${n} ${plural(n, 'закрыта', 'закрыты', 'закрыто')}`;

export function groupReleaseTasks(tasks: readonly ReleaseTask[], started: boolean): ReleaseGroup[] {
  const inPoints = usesPoints(tasks);
  const names = carriedNames(tasks);
  const title: Record<ReleaseGroupKey, string> = {
    plan: started ? 'По плану' : 'Состав', carried: names.length === 1 ? `Перенесено из ${names[0]}` : 'Перенесено',
    extra: 'Вне плана', found: 'Найдено в релизе',
  };
  const note: Record<ReleaseGroupKey, string> = {
    plan: '', carried: 'не успели в прошлый раз', extra: 'добавлено после старта', found: 'баги, добавленные после старта',
  };
  return (['plan', 'carried', 'extra', 'found'] as const).flatMap((key) => {
    const own = tasks.filter((t) => groupOf(t, started) === key).sort(byAttention);
    if (!own.length) return [];
    const closed = own.filter((t) => t.closed);
    return [{
      key, title: title[key], tasks: own, summary: `${tasksText(own.length)} · ${closedText(closed.length)}`,
      note: inPoints ? [`${points(sum(closed))} из ${ofPoints(sum(own))}`, note[key]].filter(Boolean).join(' · ') : note[key],
    }];
  });
}

export function filterChips(tasks: readonly ReleaseTask[], started: boolean): Array<{ key: ReleaseFilter; label: string; count: number }> {
  const groups = groupReleaseTasks(tasks, started);
  const returned = tasks.filter((t) => t.returns > 0).length;
  return [
    { key: 'all', label: 'Все задачи', count: tasks.length },
    ...(groups.length > 1 ? groups.map((g) => ({ key: g.key, label: g.title, count: g.tasks.length })) : []),
    ...(returned ? [{ key: 'returns' as const, label: 'Возвраты', count: returned }] : []),
  ];
}

// --- Ход ---

const sum = (tasks: readonly ReleaseTask[]): number => tasks.reduce((n, t) => n + (t.estimate ?? 0), 0);

/** Оценок мало — считаем в задачах: доля в очках врала бы про неоценённую работу. */
export function usesPoints(tasks: readonly ReleaseTask[]): boolean {
  return tasks.length > 0 && sum(tasks) > 0 && tasks.filter((t) => t.estimate !== null).length >= tasks.length * POINTS_SHARE;
}

const dayStart = (value: string | Date): number => {
  const d = typeof value === 'string' && value.length === 10 ? new Date(`${value}T00:00:00`) : new Date(value);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
};
const daysBetween = (from: string | Date, to: string | Date): number => Math.round((dayStart(to) - dayStart(from)) / DAY_MS);

export interface ReleaseTile { key: string; value: string; label: string; tone?: 'ok' | 'warn' }
export interface ReleaseProgress { headline: string; percent: number; time: string; late: boolean; tiles: ReleaseTile[] }

function timeText(r: ReleaseCard, now: Date): { time: string; late: boolean } {
  if (r.releasedAt) {
    const spare = r.endsOn ? daysBetween(r.releasedAt, r.endsOn) : null;
    return { late: false, time: spare === null ? '' : spare === 0 ? 'вышел в срок' : spare > 0 ? `раньше срока на ${daysText(spare)}` : `позже срока на ${daysText(-spare)}` };
  }
  if (!r.endsOn || r.closedAt) return { time: '', late: false };
  const left = daysBetween(now, r.endsOn);
  const until = left > 0 ? `до срока ${daysText(left)}` : left === 0 ? 'срок сегодня' : `срок прошёл ${daysText(-left)} назад`;
  const whole = r.startedAt ? daysBetween(r.startedAt, r.endsOn) : 0;
  const gone = r.startedAt ? daysBetween(r.startedAt, now) : 0;
  return { late: left < 0, time: whole > 0 && left >= 0 ? `прошло ${daysText(gone)} из ${whole} · ${until}` : until };
}

/** Прогноз считает сервер по темпу всего продукта — тот же, что в списке релизов и на «Проектах». */
function forecastTile(r: ReleaseCard, tasks: readonly ReleaseTask[], now: Date): ReleaseTile {
  if (!tasks.length) return { key: 'forecast', value: '—', label: 'прогноза нет: в релизе пусто' };
  if (tasks.every((t) => t.closed)) return { key: 'forecast', value: '—', label: 'всё закрыто, можно выпускать' };
  const { p50 = null, p85 = null } = r.forecast ?? {};
  if (!p50) return { key: 'forecast', value: '—', label: forecastGap(r.forecast) };
  const late = r.endsOn ? daysBetween(r.endsOn, p85 ?? p50) : 0;
  return {
    key: 'forecast', value: forecastDay(r.forecast, now), tone: late > 0 || (r.endsOn && !p85) ? 'warn' : 'ok',
    label: [late > 0 ? `прогноз · позже срока на ${daysText(late)}` : 'прогноз', forecastBest(r.forecast, now)].filter(Boolean).join(' · '),
  };
}

/** Полоса хода и плитки. Числа «было / стало» — в тех же единицах, что и ход. */
export function releaseProgress(r: ReleaseCard, data: ReleaseTasks, now: Date): ReleaseProgress {
  const { tasks } = data;
  const { time, late } = timeText(r, now);
  const closed = tasks.filter((t) => t.closed);
  const inPoints = usesPoints(tasks);
  const total = inPoints ? sum(tasks) : tasks.length;
  const done = inPoints ? sum(closed) : closed.length;
  const percent = total ? Math.floor((done / total) * 100) : 0;
  const headline = !tasks.length ? 'задач пока нет' : inPoints
    ? `сделано ${points(done)} из ${ofPoints(total)} · ${percent}%`
    : `закрыто ${done} из ${total} ${plural(total, 'задачи', 'задач', 'задач')} · ${percent}%`;

  const bare = tasks.filter((t) => t.estimate === null).length;
  const tiles: ReleaseTile[] = [{ key: 'tasks', value: `${closed.length} из ${tasks.length}`, label: 'задач закрыто' }];
  if (!r.startedAt) {
    const free = tasks.filter((t) => !t.closed && !t.assignee).length;
    tiles.push({ key: 'free', value: String(free), label: 'открытых без исполнителя', ...(free ? { tone: 'warn' as const } : {}) });
    tiles.push({ key: 'bare', value: String(bare), label: 'задач без оценки' });
    return { headline, percent, time, late, tiles };
  }
  if (!r.closedAt) {
    tiles.push(forecastTile(r, tasks, now));
    const size = releaseSize(data);
    const growth = size.was ? Math.round(((size.now - size.was) / size.was) * 100) : null;
    tiles.push({ key: 'growth', value: growth === null ? '—' : growth > 0 ? `+${growth}%` : growth < 0 ? `−${-growth}%` : '0%',
      label: growth === null ? 'на старте задач не было' : growth > 0 ? 'объём вырос после старта' : growth < 0 ? 'объём уменьшился после старта' : 'объём после старта тот же' });
  }
  const returns = tasks.reduce((n, t) => n + t.returns, 0);
  tiles.push({ key: 'returns', value: String(returns), label: `${plural(returns, 'возврат', 'возврата', 'возвратов')} с проверки` });
  return { headline, percent, time, late, tiles };
}

// --- Изменения после старта ---

/** Объём на старте и сейчас — в очках, если оценено почти всё, иначе в задачах. */
export function releaseSize({ tasks, gone }: ReleaseTasks): { was: number; now: number; inPoints: boolean } {
  const planned = [...tasks.filter((t) => t.planned), ...gone];
  const inPoints = usesPoints(tasks) && planned.filter((t) => t.plannedEstimate !== null).length >= planned.length * POINTS_SHARE;
  return inPoints
    ? { inPoints, was: planned.reduce((n, t) => n + (t.plannedEstimate ?? 0), 0), now: sum(tasks) }
    : { inPoints, was: planned.length, now: tasks.length };
}
export function sizeText(data: ReleaseTasks): string {
  const { was, now, inPoints } = releaseSize(data);
  return `было ${inPoints ? pointsText(was) : tasksText(was)} · стало ${inPoints ? points(now) : now}`;
}

export interface ReleaseChangeLine { key: string; sign: '+' | '−'; text: string; detail: string }
export interface ReleaseChangeItem { id: number; sign: '+' | '−'; key: string; title: string; detail: string; at: string | null }

export const NO_REASON = 'причина не указана';
const WHY_GONE: Record<ReleaseGoneTask['why'], string> = { moved: 'перенесена', removed: 'убрана из релиза', deleted: 'удалена', duplicate: 'отмечена дублем' };
const goneText = (t: ReleaseGoneTask): string => (t.why === 'moved' ? `перенесена в ${t.movedTo}` : WHY_GONE[t.why]);
const addedText = (t: ReleaseTask): string => t.reason ?? (t.carriedFrom ? `перенесена из ${t.carriedFrom.name ?? 'другого релиза'}` : NO_REASON);

/** До двух разных пояснений в строке; остальное — во «Всей истории». */
function brief(texts: readonly string[]): string {
  const unique = [...new Set(texts)].sort((a, b) => Number(a === NO_REASON) - Number(b === NO_REASON));
  return unique.length > 2 ? `${unique.slice(0, 2).join('; ')} и ещё ${unique.length - 2}` : unique.join('; ');
}

export function changeLines(data: ReleaseTasks): ReleaseChangeLine[] {
  const added = data.tasks.filter((t) => !t.planned);
  const size = (tasks: readonly ReleaseTask[]): string => (usesPoints(data.tasks) && sum(tasks) ? ` · ${pointsText(sum(tasks))}` : '');
  const texts: Record<ReleaseGroupKey, (n: number) => string> = {
    plan: tasksText,
    carried: (n) => `${tasksText(n)} из прошлого релиза`,
    extra: (n) => `${tasksText(n)} вне плана`,
    found: (n) => `${n} ${plural(n, 'баг найден', 'бага найдено', 'багов найдено')} в релизе`,
  };
  const lines: ReleaseChangeLine[] = (['extra', 'found', 'carried'] as const).flatMap((key) => {
    const own = added.filter((t) => groupOf(t, true) === key);
    return own.length ? [{ key, sign: '+' as const, text: texts[key](own.length) + size(own), detail: brief(own.map(addedText)) }] : [];
  });
  if (data.gone.length) {
    const n = data.gone.length;
    const moved = [...new Set(data.gone.flatMap((t) => (t.movedTo ? [t.movedTo] : [])))];
    lines.push(moved.length === 1 && data.gone.every((t) => t.why === 'moved')
      ? { key: 'gone', sign: '−', text: `${tasksText(n)} ${plural(n, 'перенесена', 'перенесены', 'перенесено')} в ${moved[0]}`, detail: '' }
      : { key: 'gone', sign: '−', text: `${tasksText(n)} ${plural(n, 'ушла', 'ушли', 'ушло')} из релиза`, detail: brief(data.gone.map(goneText)) });
  }
  return lines;
}

/** «Вся история»: каждое добавление и уход, последние сверху. */
export function changeItems(data: ReleaseTasks): ReleaseChangeItem[] {
  return [
    ...data.tasks.filter((t) => !t.planned).map((t): ReleaseChangeItem => ({
      id: t.id, sign: '+', key: t.key, title: t.title, at: t.addedAt, detail: [addedText(t), t.addedBy].filter(Boolean).join(' · ') })),
    ...data.gone.map((t): ReleaseChangeItem => ({ id: t.id, sign: '−', key: t.key, title: t.title, at: t.goneAt, detail: goneText(t) })),
  ].sort((a, b) => (b.at ?? '').localeCompare(a.at ?? '') || b.id - a.id);
}

// --- Выкладка и строка задачи ---

export interface ReleaseStage { name: string; text: string; detail: string; done: boolean }

/** Докуда дошёл код задач релиза. Нет задач с кодом — нет и строк. */
export function releaseStages(tasks: readonly ReleaseTask[]): ReleaseStage[] {
  const coded = tasks.flatMap((t) => (t.code ? [t.code] : []));
  if (!coded.length) return [];
  const waiting = new Map<string, number>();
  for (const c of coded) if (!c.live && c.reached) waiting.set(c.reached, (waiting.get(c.reached) ?? 0) + 1);
  const last = new Map<string, { live: number; all: number; since: string }>();
  for (const c of coded) {
    const row = last.get(c.stage) ?? { live: 0, all: 0, since: '' };
    last.set(c.stage, { all: row.all + 1, live: row.live + Number(c.live), since: c.live && c.since && c.since > row.since ? c.since : row.since });
  }
  const unshipped = coded.filter((c) => !c.live && !c.reached).length;
  return [
    ...(unshipped ? [{ name: 'Ещё не выложено', text: tasksText(unshipped), detail: 'код есть, на стендах его нет', done: false }] : []),
    ...[...waiting].map(([name, n]) => ({ name, text: tasksText(n), detail: 'ждут следующего этапа', done: false })),
    ...[...last].map(([name, s]) => ({
      name, text: `${s.live} из ${s.all} ${plural(s.all, 'задачи', 'задач', 'задач')}`, detail: s.since ? `последняя выкладка ${ddmm(s.since)}` : 'пока ничего', done: s.live > 0,
    })),
  ];
}

export function taskStatus(t: ReleaseTask): { label: string; tone: DevTone } {
  const name = t.statusName ?? 'без статуса';
  if (t.closed) return { label: name, tone: 'success' };
  if (t.returns) return { label: `${name} · возврат${t.returns > 1 ? ` ${t.returns}` : ''}`, tone: 'warning' };
  return { label: name, tone: t.statusKey === 'review' ? 'warning' : t.statusKey === 'in_progress' ? 'info' : 'neutral' };
}

export function taskMeta(t: ReleaseTask, productName: string): string {
  return [t.key, t.projectName && t.projectName !== productName ? t.projectName : '', t.sprintName ?? '', t.assignee?.name ?? 'без исполнителя']
    .filter(Boolean).join(' · ');
}

/** Спринты, в которых идут задачи релиза, — для подписи под названием. */
export function sprintsText(tasks: readonly ReleaseTask[]): string {
  const names = [...new Set(tasks.flatMap((t) => (t.sprintName ? [t.sprintName] : [])))].sort((a, b) => a.localeCompare(b, 'ru', { numeric: true }));
  if (!names.length) return '';
  return names.length <= 2 ? names.join(', ') : `${names.length} ${plural(names.length, 'спринт', 'спринта', 'спринтов')}`;
}

export const openLeft = (tasks: readonly ReleaseTask[]): number => tasks.filter((t) => !t.closed).length;
