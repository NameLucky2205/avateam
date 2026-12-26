// Релиз продукта на экранах (GitLab #386): подписи и правила показа долей — в одном месте.
import type { ProductRelease, ReleaseCard, ReleaseHead, ReleaseMissing, ReleaseShare, ReleaseState } from '../api/dev-product-releases';
import { dayWithYear } from './dev-dates';
import type { DevTone } from './dev-tones';
import { i18n, t } from '@/i18n';

/** Доли считаются правами смотрящего: подпись стоит у них всегда и у всех, чтобы не выдать скрытое. */
export const RELEASE_SCOPE_NOTE = i18n('по доступным вам задачам');

/** «Осенний выпуск · v1.4». */
export function releaseTitle(r: Pick<ReleaseHead, 'name' | 'version'>): string {
  return r.version ? `${r.name} · ${r.version}` : r.name;
}

/** Название и срок — для выбора релиза в списке. */
export function releaseOption(r: ReleaseHead): string {
  return r.endsOn ? t('{v0} · до {v1}', { v0: releaseTitle(r), v1: dayWithYear(r.endsOn) }) : releaseTitle(r);
}

export function shareName(s: ReleaseShare): string {
  return s.projectName ?? t('Другие задачи');
}

export function doneText(s: { total: number; closed: number; percent: number }): string {
  return s.total ? t('{v0} из {v1} · {v2}%', { v0: s.closed, v1: s.total, v2: s.percent }) : t('задач нет');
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
  { key: 'why', label: i18n('Зачем'), placeholder: i18n('Что изменится, когда релиз выйдет') },
  { key: 'audience', label: i18n('Для кого'), placeholder: i18n('Кому это нужно') },
  { key: 'success', label: i18n('Как поймём'), placeholder: i18n('По чему увидим, что получилось') },
] as const;

export const RELEASE_STATE: Record<ReleaseState, { text: string; tone: string; dot: DevTone }> = {
  draft: { text: i18n('черновик'), tone: 'bg-muted text-muted-foreground', dot: 'neutral' },
  planned: { text: i18n('планируется'), tone: 'bg-muted text-foreground', dot: 'neutral' },
  active: { text: i18n('в работе'), tone: 'bg-status-info-bg text-status-info-fg', dot: 'info' },
  released: { text: i18n('выпущен'), tone: 'bg-status-success-bg text-status-success-fg', dot: 'success' },
  archived: { text: i18n('в архиве'), tone: 'bg-muted text-muted-foreground', dot: 'neutral' },
};

/** «Релиз продукта Портал · в работе с 1 дек. 2026 · срок 30 янв. 2027 · ведёт Анна». */
export function releaseSubtitle(r: ReleaseCard): string {
  return [
    t('Релиз продукта {v0}', { v0: r.productName }),
    r.releasedAt ? t('выпущен {v0}', { v0: dayWithYear(r.releasedAt) }) : r.startedAt ? t('в работе с {v0}', { v0: dayWithYear(r.startedAt) }) : '',
    r.endsOn ? t('срок {v0}', { v0: dayWithYear(r.endsOn) }) : t('без срока'),
    r.owner ? t('ведёт {v0}', { v0: r.owner.name }) : t('без ответственного'),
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
    return { key, title, detail: lost.length ? t('Не хватает: {v0}', { v0: missingText(lost) }) : '', state: lost.length ? 'missing' : 'ok' };
  };
  const late = r.endsOn !== null && r.endsOn < today;
  return [
    required('business', t('Бизнес-задача заполнена'), ['why', 'audience', 'success']),
    required('version', t('Версия и срок заданы'), ['version', 'due']),
    required('owner', t('Есть ответственный'), ['owner']),
    required('product', t('Продукт готов выпускать релизы'), ['product']),
    { key: 'tasks', title: t('В релизе есть задачи'), state: r.total ? 'ok' : 'note',
      detail: r.total ? t('Сейчас их {v0} — {v1}', { v0: r.total, v1: t(RELEASE_SCOPE_NOTE) }) : t('Всё, что добавите потом, будет считаться изменением после старта') },
    ...(late ? [{ key: 'late', title: t('Срок ещё впереди'), state: 'note' as const, detail: t('Срок {v0} уже прошёл', { v0: dayWithYear(r.endsOn) }) }] : []),
  ];
}
