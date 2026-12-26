// Пространства базы знаний (GitLab #305): единый список пространств с правами.
//
// Две модели прав не смешиваются:
// - «Компания» (wiki) — правила wiki-access.ts / wiki-rights.ts (доступно всем сотрудникам,
//   управление закрытыми ветками — owner/admin);
// - «Поддержка» (helpdesk) — правила helpdesk/knowledge-access.ts (команды из настройки
//   аккаунта и owner/admin).
// Внешним пользователям (!isStaff) возвращается 403 до обращения в БД.
import { i18n, t } from '@avateam/shared';
import { assertWikiStaff } from '../dev/wiki-access.js';
import { wikiSpaceSchema } from '../dev/wiki.js';
import type { WikiSpace } from '../dev/wiki-rights.js';
import { canManageHelpdeskKnowledge, canReadHelpdeskKnowledge } from '../helpdesk/knowledge-access.js';
import { accountId } from '../metamodel.js';
import { isManagerRole } from '../record-rights.js';
import type { Viewer } from '../records.js';

export interface KnowledgeSpaceInfo {
  key: WikiSpace;
  label: string;
  canRead: boolean;
  canManage: boolean;
}

const SPACE_LABELS: Readonly<Record<WikiSpace, string>> = {
  wiki: i18n('Компания'),
  helpdesk: i18n('Поддержка'),
};

export async function listKnowledgeSpaces(viewer: Viewer): Promise<{ spaces: KnowledgeSpaceInfo[] }> {
  assertWikiStaff(viewer);
  const acc = await accountId();
  const canReadHelpdesk = await canReadHelpdeskKnowledge(viewer, acc);
  const canManageHelpdesk = canManageHelpdeskKnowledge(viewer);
  const canManageWiki = isManagerRole(viewer.role);

  const spaces: KnowledgeSpaceInfo[] = wikiSpaceSchema.options.map((key) => {
    if (key === 'helpdesk') {
      return {
        key,
        label: t(SPACE_LABELS[key]),
        canRead: canReadHelpdesk,
        canManage: canManageHelpdesk,
      };
    }
    return {
      key,
      label: t(SPACE_LABELS[key]),
      canRead: true,
      canManage: canManageWiki,
    };
  });

  return { spaces };
}
