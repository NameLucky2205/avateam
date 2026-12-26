import type { RecordDependents, RecordDependentGroup } from '../api';
import { i18n, t } from '@/i18n';

/**
 * «Затронет» в подтверждении удаления — с тем, что ссылается на запись.
 *
 * Было (GitLab #103): «Только эта запись» для контрагента со сделкой и
 * контактом. Удаление его не трогает связанных сразу, но после зачистки
 * Корзины у них пропадёт контрагент (родитель, проект) — человек должен знать
 * об этом до нажатия, а не после.
 */
const RELATION_LABEL: Record<RecordDependentGroup['relation'], string> = {
  counterparty: i18n('указана контрагентом'),
  parent: i18n('дочерние'),
  project: i18n('в проекте'),
  link: i18n('связи'),
};

function groupText(g: RecordDependentGroup): string {
  const names = g.samples.map((s) => `#${s.id} «${s.title || t('без названия')}»`).join(', ');
  const more = g.count > g.samples.length ? t(' и ещё {v0}', { v0: g.count - g.samples.length }) : '';
  return `${g.typeName} — ${g.count}: ${names}${more}`;
}

/** Строки «Затронет» по видам связи; пусто — ни на что не ссылаются. */
export function dependentsLines(deps: RecordDependents | null): string[] {
  if (!deps || deps.total === 0) return [];
  const order: RecordDependentGroup['relation'][] = ['counterparty', 'parent', 'project', 'link'];
  return order
    .map((relation) => {
      const groups = deps.groups.filter((g) => g.relation === relation);
      return groups.length ? `${t(RELATION_LABEL[relation])}: ${groups.map(groupText).join('; ')}` : '';
    })
    .filter(Boolean);
}

/**
 * Текст «Затронет» для пометки «На удаление» и удаления в Корзину.
 * deps = null — связи узнать не удалось: так и говорим, а не «только эта запись».
 */
export function dependentsScope(deps: RecordDependents | null, failed: boolean): string {
  if (failed) return t('Эта запись. Связанные записи проверить не удалось — посмотрите вкладку «Связи» перед удалением.');
  const lines = dependentsLines(deps);
  if (!lines.length) return t('Только эта запись — другие на неё не ссылаются.');
  return t('Эта запись и ссылки на неё ({v0}):\n• {v1}\n', { v0: deps!.total, v1: lines.join('\n• ') })
    + t('Сами записи останутся; после окончательного удаления из Корзины у них пропадёт ссылка на эту.');
}
