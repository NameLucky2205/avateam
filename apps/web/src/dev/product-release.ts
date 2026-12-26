// Релиз продукта на экранах (GitLab #386): подписи и правила показа долей — в одном месте.
import type { ProductRelease, ReleaseCard, ReleaseHead, ReleaseMissing, ReleaseShare, ReleaseState } from '../api/dev-product-releases';
import { dayWithYear } from './dev-dates';
import type { DevTone } from './dev-tones';

/** Доли считаются правами смотрящего: подпись стоит у них всегда и у всех, чтобы не выдать скрытое. */
export const RELEASE_SCOPE_NOTE = 'по доступным вам задачам';

/** «Осенний выпуск · v1.4». */
export function releaseTitle(r: Pick<ReleaseHead, 'name' | 'version'>): string {
  return r.version ? `${r.name} · ${r.version}` : r.name;
}

/** Название и срок — для выбора релиза в списке. */
export function releaseOption(r: ReleaseHead): string {
  return r.endsOn ? `${releaseTitle(r)} · до ${dayWithYear(r.endsOn)}` : releaseTitle(r);
}

export function shareName(s: ReleaseShare): string {
  return s.projectName ?? 'Другие задачи';
}

export function doneText(s: { total: number; closed: number; percent: number }): string {
  return s.total ? `${s.closed} из ${s.total} · ${s.percent}%` : 'задач нет';
}

/** Блок «По проектам» нужен, когда в релизе есть что-то кроме задач самого продукта. */
export function showsShares(r: ProductRelease): boolean {
  return r.projects.some((p) => p.projectId !== r.productId);
}

/** Релизы для роадмапа проекта: у продукта — его собственные, у проекта — те, где есть его задачи. */
export function releasesOfProject(releases: readonly ProductRelease[], projectId: number): ProductRelease[] {
  return releases.filter((r) => !r.closedAt && (r.productId === projectId || r.projects.some((p) => p.projectId === projectId)));
}

/** Бизнес-задача релиза (GitLab #392): три вопроса, без ответа на которые его не запускают. */
export const BUSINESS_FIELDS = [
  { key: 'why', label: 'Зачем', placeholder: 'Что изменится, когда релиз выйдет' },
  { key: 'audience', label: 'Для кого', placeholder: 'Кому это нужно' },
  { key: 'success', label: 'Как поймём', placeholder: 'По чему увидим, что получилось' },
] as const;

export const RELEASE_STATE: Record<ReleaseState, { text: string; tone: string; dot: DevTone }> = {
  draft: { text: 'черновик', tone: 'bg-muted text-muted-foreground', dot: 'neutral' },
  planned: { text: 'планируется', tone: 'bg-muted text-foreground', dot: 'neutral' },
  active: { text: 'в работе', tone: 'bg-status-info-bg text-status-info-fg', dot: 'info' },
  released: { text: 'выпущен', tone: 'bg-status-success-bg text-status-success-fg', dot: 'success' },
  archived: { text: 'в архиве', tone: 'bg-muted text-muted-foreground', dot: 'neutral' },
};

/** «Релиз продукта Портал · в работе с 1 дек. 2026 · срок 30 янв. 2027 · ведёт Анна». */
export function releaseSubtitle(r: ReleaseCard): string {
  return [
    `Релиз продукта ${r.productName}`,
    r.releasedAt ? `выпущен ${dayWithYear(r.releasedAt)}` : r.startedAt ? `в работе с ${dayWithYear(r.startedAt)}` : '',
    r.endsOn ? `срок ${dayWithYear(r.endsOn)}` : 'без срока',
    r.owner ? `ведёт ${r.owner.name}` : 'без ответственного',
  ].filter(Boolean).join(' · ');
}

export function missingText(missing: readonly ReleaseMissing[]): string {
  return missing.map((m) => m.text).join(', ');
}

export interface StartCheck { key: string; title: string; detail: string; state: 'ok' | 'missing' | 'note' }

/** Строки «Проверки перед запуском». Обязательное решает сервер (missing), замечания — подсказка. */
export function startChecks(r: ReleaseCard, today: string): StartCheck[] {
  const required = (key: string, title: string, keys: ReadonlyArray<ReleaseMissing['key']>): StartCheck => {
    const lost = r.missing.filter((m) => keys.includes(m.key));
    return { key, title, detail: lost.length ? `Не хватает: ${missingText(lost)}` : '', state: lost.length ? 'missing' : 'ok' };
  };
  const late = r.endsOn !== null && r.endsOn < today;
  return [
    required('business', 'Бизнес-задача заполнена', ['why', 'audience', 'success']),
    required('version', 'Версия и срок заданы', ['version', 'due']),
    required('owner', 'Есть ответственный', ['owner']),
    required('product', 'Продукт готов выпускать релизы', ['product']),
    { key: 'tasks', title: 'В релизе есть задачи', state: r.total ? 'ok' : 'note',
      detail: r.total ? `Сейчас их ${r.total} — ${RELEASE_SCOPE_NOTE}` : 'Всё, что добавите потом, будет считаться изменением после старта' },
    ...(late ? [{ key: 'late', title: 'Срок ещё впереди', state: 'note' as const, detail: `Срок ${dayWithYear(r.endsOn)} уже прошёл` }] : []),
  ];
}
