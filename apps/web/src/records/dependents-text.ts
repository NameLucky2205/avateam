import type { RecordDependents, RecordDependentGroup } from '../api';

/**
 * «Затронет» в подтверждении удаления — с тем, что ссылается на запись.
 *
 * Было (GitLab #103): «Только эта запись» для контрагента со сделкой и
 * контактом. Удаление его не трогает связанных сразу, но после зачистки
 * Корзины у них пропадёт контрагент (родитель, проект) — человек должен знать
 * об этом до нажатия, а не после.
 */
const RELATION_LABEL: Record<RecordDependentGroup['relation'], string> = {
  counterparty: 'указана контрагентом',
  parent: 'дочерние',
  project: 'в проекте',
  link: 'связи',
};

function groupText(g: RecordDependentGroup): string {
  const names = g.samples.map((s) => `#${s.id} «${s.title || 'без названия'}»`).join(', ');
  const more = g.count > g.samples.length ? ` и ещё ${g.count - g.samples.length}` : '';
  return `${g.typeName} — ${g.count}: ${names}${more}`;
}

/** Строки «Затронет» по видам связи; пусто — ни на что не ссылаются. */
export function dependentsLines(deps: RecordDependents | null): string[] {
  if (!deps || deps.total === 0) return [];
  const order: RecordDependentGroup['relation'][] = ['counterparty', 'parent', 'project', 'link'];
  return order
    .map((relation) => {
      const groups = deps.groups.filter((g) => g.relation === relation);
      return groups.length ? `${RELATION_LABEL[relation]}: ${groups.map(groupText).join('; ')}` : '';
    })
    .filter(Boolean);
}

/**
 * Текст «Затронет» для пометки «На удаление» и удаления в Корзину.
 * deps = null — связи узнать не удалось: так и говорим, а не «только эта запись».
 */
export function dependentsScope(deps: RecordDependents | null, failed: boolean): string {
  if (failed) return 'Эта запись. Связанные записи проверить не удалось — посмотрите вкладку «Связи» перед удалением.';
  const lines = dependentsLines(deps);
  if (!lines.length) return 'Только эта запись — другие на неё не ссылаются.';
  return `Эта запись и ссылки на неё (${deps!.total}):\n• ${lines.join('\n• ')}\n`
    + 'Сами записи останутся; после окончательного удаления из Корзины у них пропадёт ссылка на эту.';
}
