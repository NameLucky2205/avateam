// Всё о коде задачи одним ответом — панель «Разработка» карточки (GitLab #166):
// коммиты, ветки, MR, последний пайплайн, где выложено.
import { isWorkFinished, recordGitLinks, type RecordGitLinks } from './links.js';
import { latestPipelines, type PipelineView } from './pipelines.js';
import { deliveriesOf, type DeliveryView } from './deployments.js';
import { projectCodeOfRecord, type ProjectCodeMode } from '../dev/project-code.js';
import { deploySchemesSeenBy } from '../dev/deploy-scheme.js';
import { releaseStates, type ReleaseState } from '../dev/release-state.js';
import type { DeployScheme } from '../dev/deploy-scheme-rules.js';
import type { ProductRef } from '../dev/products.js';
import { visibleProjectTitles } from '../dev/visible-projects.js';
import type { Viewer } from '../records.js';

export interface RecordGitPanel extends RecordGitLinks {
  pipeline: PipelineView | null;
  deliveries: DeliveryView[];
  /** Где код проекта задачи: 'none' — проект без кода, null — не указано (GitLab #360). */
  projectCodeMode: ProjectCodeMode | null;
  /** Ключ задач проекта задачи («KZ» → KZ-60408); null — общий AVA (GitLab #372). */
  projectTaskKey: string | null;
  /** Схема выкладки проекта: по ней цепочка показывает и ещё не пройденные этапы; null — схемы нет (GitLab #383). */
  deployScheme: DeployScheme | null;
  /** Продукт, у которого проект взял схему; null — схема своя, её нет или продукт человеку закрыт (GitLab #386). */
  deploySchemeProduct: ProductRef | null;
  /** Работа объявлена законченной: влит закрывающий MR или есть коммит с «fixes», открытых закрывающих MR нет. */
  workFinished: boolean;
  /** Доехал ли код до последнего этапа: основание для «Готово»; null — схемы или кода нет (GitLab #384). */
  release: ReleaseState | null;
}

export async function recordGitPanel(recordId: number, viewer?: Viewer): Promise<RecordGitPanel> {
  const schemes = await deploySchemesSeenBy([recordId], viewer);
  const { productId = null, ...deployScheme } = schemes.get(recordId) ?? {};
  const [links, pipes, deliveries, projectCode, workFinished, releases, titles] = await Promise.all([
    recordGitLinks(recordId), latestPipelines([recordId]), deliveriesOf([recordId], schemes), projectCodeOfRecord(recordId),
    isWorkFinished(recordId), releaseStates([recordId], schemes),
    viewer && productId !== null ? visibleProjectTitles(viewer, [productId]) : new Map<number, string>(),
  ]);
  return {
    ...links, pipeline: pipes.get(recordId) ?? null, deliveries: deliveries.get(recordId) ?? [],
    projectCodeMode: projectCode.codeMode, projectTaskKey: projectCode.taskKey,
    deployScheme: 'stages' in deployScheme ? deployScheme as DeployScheme : null,
    deploySchemeProduct: productId !== null && titles.has(productId) ? { id: productId, title: titles.get(productId)! } : null,
    workFinished, release: releases.get(recordId) ?? null,
  };
}
