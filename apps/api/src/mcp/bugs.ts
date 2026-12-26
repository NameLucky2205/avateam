// MCP-инструменты багрепортов («жучок»): список, переписка, ответ репортёру, закрытие.
//
// Разбор жучков шёл через интерфейс сессией человека: агент чинил баг, а
// закрыть репорт и ответить репортёру не мог — это делал человек, и в истории
// репорта работа агента выглядела сделанной им (правило: работа агента — под
// его учёткой). Права — те же, что у кнопок: список и закрытие — тому, кто
// ведёт баги (assertCanManage), ответ — тому, кто видит репорт.
import { assertCanManage, assertCanSee, listBugReports, patchBugReport } from '../bug-reports.js';
import { addBugComment, listBugComments } from '../bugs/comments.js';
import { asObject, optionalString, requireId, requireString, InvalidToolArgs, type McpTool } from './args.js';
import { t } from '@avateam/shared';

const MAX_TEXT = 4000;
const MAX_RESOLUTION = 2000;
const actorOf = (viewer: { userId: number; role: string }) => ({ userId: viewer.userId, role: viewer.role });

export const bugTools: McpTool[] = [
  {
    name: 'list_bug_reports',
    description: 'Багрепорты «жучка»: номер, статус, текст, кто прислал, адрес страницы, число комментариев. '
      + 'По умолчанию открытые. Доступно тем, кто ведёт баги (администраторы).',
    inputSchema: {
      type: 'object',
      properties: { status: { type: 'string', enum: ['open', 'resolved', 'all'], description: 'Статус, по умолчанию open' } },
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const status = optionalString(asObject(args ?? {}), 'status') ?? 'open';
      if (!['open', 'resolved', 'all'].includes(status)) throw new InvalidToolArgs('Поле "status": open, resolved или all');
      await assertCanManage(actorOf(viewer));
      const reports = (await listBugReports(status as 'open' | 'resolved' | 'all')).map((r) => ({
        id: r.id, status: r.status, description: r.description, reporterName: r.reporterName,
        url: (r.diagnostics as { url?: string } | null)?.url ?? null, commentCount: r.commentCount, createdAt: r.createdAt,
      }));
      return { reports, count: reports.length };
    },
  },
  {
    // Без переписки разбор слепой: репорт оставлен открытым, а почему — «исправлено
    // частично», «ждём данных», «дубль» — записано только в ней.
    name: 'bug_report_comments',
    description: 'Переписка в багрепорте: кто, что и когда ответил. Читать перед тем, как закрывать или '
      + 'объявлять репорт дублем — причина, почему он открыт, записана здесь.',
    inputSchema: {
      type: 'object',
      properties: { reportId: { type: 'integer', minimum: 1, description: 'Номер багрепорта' } },
      required: ['reportId'],
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const reportId = requireId(asObject(args), 'reportId');
      await assertCanSee(actorOf(viewer), reportId);
      const comments = (await listBugComments(reportId)).map((c) => ({
        authorName: c.authorName, text: c.text, createdAt: c.createdAt,
      }));
      return { reportId, comments, count: comments.length };
    },
  },
  {
    name: 'comment_bug_report',
    description: 'Ответить в багрепорте (репортёр получит уведомление): что сделано, где проверить, номер задачи.',
    inputSchema: {
      type: 'object',
      properties: {
        reportId: { type: 'integer', minimum: 1, description: 'Номер багрепорта' },
        text: { type: 'string', minLength: 1, maxLength: MAX_TEXT, description: 'Текст ответа' },
      },
      required: ['reportId', 'text'],
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args);
      const reportId = requireId(obj, 'reportId');
      const text = requireString(obj, 'text');
      if (text.length > MAX_TEXT) throw new InvalidToolArgs(t('Текст длиннее {v0} символов', { v0: MAX_TEXT }));
      await assertCanSee(actorOf(viewer), reportId);
      const comment = await addBugComment(viewer.userId, reportId, text);
      return { comment, comments: (await listBugComments(reportId)).length };
    },
  },
  {
    name: 'resolve_bug_report',
    description: 'Закрыть багрепорт как исправленный: репортёр получит «Баг устранён, проверьте ещё раз» с комментарием. '
      + 'Закрывать только после выкладки исправления на боевой.',
    inputSchema: {
      type: 'object',
      properties: {
        reportId: { type: 'integer', minimum: 1, description: 'Номер багрепорта' },
        comment: { type: 'string', maxLength: MAX_RESOLUTION, description: 'Что исправлено и где проверить' },
      },
      required: ['reportId'],
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args);
      const reportId = requireId(obj, 'reportId');
      const comment = optionalString(obj, 'comment')?.trim();
      if (comment && comment.length > MAX_RESOLUTION) throw new InvalidToolArgs(t('Комментарий длиннее {v0} символов', { v0: MAX_RESOLUTION }));
      await assertCanManage(actorOf(viewer));
      await patchBugReport(actorOf(viewer), reportId, { status: 'resolved', ...(comment ? { resolutionComment: comment } : {}) });
      return { reportId, status: 'resolved' };
    },
  },
];
