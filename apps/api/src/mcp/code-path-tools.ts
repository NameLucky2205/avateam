// MCP-инструменты пути кода (GitLab #454):
//   * get_task_code_path — одним запросом отвечает, на проде ли задача, какие у неё
//     ветки, запросы на слияние (MR), последний пайплайн и выкладки;
//   * get_project_code_path — по проекту показывает, что сейчас на проде и что ждёт
//     выкладки (ветки, открытые MR, сборки и этапы схемы выкладки).
import { getRecord } from '../records.js';
import { recordGitPanel } from '../git/panel.js';
import { readCodePath } from '../dev/code-path.js';
import { asObject, NOT_FOUND, requireId, type McpTool } from './args.js';

export const codePathTools: McpTool[] = [
  {
    name: 'get_task_code_path',
    description:
      'Путь кода по задаче одним запросом: ветки, запросы на слияние (MR), коммиты, последний пайплайн, выкладки по окружениям '
      + 'и готовый ответ onProd (доехал ли весь код задачи до последнего этапа схемы выкладки).',
    inputSchema: {
      type: 'object',
      properties: {
        recordId: { type: 'integer', minimum: 1, description: 'id задачи' },
      },
      required: ['recordId'],
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args);
      const recordId = requireId(obj, 'recordId');
      const rec = await getRecord(recordId, viewer);
      if (!rec) throw NOT_FOUND(`Задача #${recordId}`);

      const panel = await recordGitPanel(recordId, viewer);
      const onProd = panel.release?.live === true;
      const currentStage = onProd
        ? panel.release!.stage
        : panel.release?.reached ?? (panel.mrs.some((m) => m.state === 'opened' || m.state === 'draft') ? 'review' : panel.branches.length > 0 || panel.commits.length > 0 ? 'development' : null);

      return {
        recordId: rec.id,
        title: rec.title,
        statusKey: rec.statusKey,
        onProd,
        readyToClose: panel.release?.ready === true,
        currentStage,
        workFinished: panel.workFinished,
        release: panel.release,
        projectCodeMode: panel.projectCodeMode,
        projectTaskKey: panel.projectTaskKey,
        branches: panel.branches,
        mrs: panel.mrs,
        commits: panel.commits,
        pipeline: panel.pipeline,
        deliveries: panel.deliveries,
        deployScheme: panel.deployScheme,
        deploySchemeProduct: panel.deploySchemeProduct,
      };
    },
  },
  {
    name: 'get_project_code_path',
    description:
      'Путь кода по проекту: что сейчас выложено на прод (onProd), что влито или стоит на промежуточных этапах и ждёт выкладки (waitingDeploy), '
      + 'а также активные ветки, открытые MR, сборки, история выкладок и статистика за 30 дней.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'integer', minimum: 1, description: 'id проекта' },
      },
      required: ['projectId'],
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args);
      const projectId = requireId(obj, 'projectId');
      const path = await readCodePath(projectId, viewer);

      const finalStage = path.stages.find((s) => s.kind === 'prod') ?? path.stages.at(-1) ?? null;
      const onProd = finalStage
        ? {
            stageId: finalStage.id,
            stageName: finalStage.name,
            kind: finalStage.kind,
            targets: finalStage.targets.map((t) => ({
              repoId: t.repoId,
              branch: t.branch,
              environment: t.environment,
              current: t.current,
              latest: t.latest,
            })),
          }
        : null;

      const waitingDeploy = path.stages
        .filter((s) => s.tasksTotal > 0 || (s.waiting && s.waiting.total > 0))
        .map((s) => ({
          stageId: s.id,
          stageName: s.name,
          kind: s.kind,
          tasksTotal: s.tasksTotal,
          tasks: s.tasks,
          waitingMrsTotal: s.waiting?.total ?? 0,
          waitingMrs: s.waiting?.items ?? [],
        }));

      return {
        ...path,
        onProd,
        waitingDeploy,
      };
    },
  },
];
