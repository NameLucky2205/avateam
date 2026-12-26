// Автогенератор справочника MCP-инструментов и агентских сценариев (GitLab #459).
//
// Единственный источник правды — живой реестр tools.ts и политика ключей key-policy.ts.
// Вывод полностью детерминирован (без дат и локальных путей), чтобы CI-тест
// reference-sync.test.ts ловил любое расхождение между кодом и docs/agent/mcp-tools.md.
import { tools, type JsonSchema, type McpTool } from './tools.js';
import {
  ACTIVITY_KEY_TOOLS,
  KEY_TOOL_GROUPS,
  keyToolCatalog,
  MAIL_KEY_TOOLS,
  type KeyToolEntry,
} from './key-policy.js';
import { DEFAULT_DRY_RUN_TOOLS, withIdempotencySchema } from './idempotency.js';

export interface McpAgentScenarioStep {
  tool: string;
  note: string;
}

export interface McpAgentScenario {
  id: string;
  title: string;
  goal: string;
  steps: readonly McpAgentScenarioStep[];
}

/** Короткие рабочие сценарии для агентов: каждое имя инструмента проверяется тестом по tools.ts. */
export const MCP_AGENT_SCENARIOS: readonly McpAgentScenario[] = [
  {
    id: 'triage-inbox',
    title: 'Разобрать входящие',
    goal: 'Найти неразобранные задачи без приоритета, модуля или исполнителя, отсеять дубли и разложить по работе.',
    steps: [
      { tool: 'list_inbox', note: 'получить список неразобранных записей (с фильтром по projectId при необходимости)' },
      { tool: 'search_records', note: 'проверить, нет ли уже открытого дубля по теме' },
      { tool: 'get_record', note: 'прочитать карточку, контекст и историю перед решением' },
      { tool: 'triage_record', note: 'принять (accept), отклонить (reject) или связать дубликат (duplicate) с обязательным reason; при сомнении сначала с dry_run=true' },
      { tool: 'set_estimate', note: 'выставить оценку в очках, если принятая задача готова к планированию' },
    ],
  },
  {
    id: 'task-to-prod',
    title: 'Провести задачу до прода',
    goal: 'Взять задачу в работу, зафиксировать код и результат, убедиться что правка доехала до прода и закрыть задачу.',
    steps: [
      { tool: 'get_backlog', note: 'выбрать задачу по приоритету очереди бэклога и проверить её оценку' },
      { tool: 'sprint_assign', note: 'взять задачу в спринт доски (при необходимости)' },
      { tool: 'take_in_work', note: 'зафиксировать старт работы, перевести задачу в работу и погасить упоминание' },
      { tool: 'link_commit', note: 'привязать коммит, если правка сделана в репозитории без вебхука' },
      { tool: 'get_task_code_path', note: 'проверить ветку, MR, пайплайн и флаг onProd (доехал ли код до прода)' },
      { tool: 'add_task_result', note: 'записать проверяемый итог выполнения задачи' },
      { tool: 'log_time', note: 'отметить затраченные минуты' },
      { tool: 'log_tokens', note: 'отметить расход токенов' },
      { tool: 'set_status', note: 'закрыть задачу (при наличии подзадач сначала проверить через dry_run=true)' },
    ],
  },
  {
    id: 'sprint-and-release',
    title: 'Собрать и закрыть спринт, проверить выпуск',
    goal: 'Оценить очередь, собрать и запустить спринт, отследить выкладку и безопасно закрыть спринт с решениями по хвостам.',
    steps: [
      { tool: 'get_backlog', note: 'прочитать бэклог, вехи, ёмкость открытых спринтов и скорость команды (velocity)' },
      { tool: 'bulk_set_estimate', note: 'оценить пачку однотипных задач (сначала dry_run=true по умолчанию, затем dry_run=false)' },
      { tool: 'reorder_backlog', note: 'выстроить верх очереди перед наполнением спринта' },
      { tool: 'create_sprint', note: 'создать запланированный спринт с датами, целью и ёмкостью' },
      { tool: 'sprint_assign', note: 'набрать задачи в спринт (или убрать лишние через sprint_remove)' },
      { tool: 'start_sprint', note: 'запустить спринт после заполнения дат, цели и ёмкости' },
      { tool: 'get_project_code_path', note: 'проверить, что уже на проде (onProd) и что влито, но ждёт выкладки (waitingDeploy)' },
      { tool: 'close_sprint', note: 'выполнить предпросмотр закрытия (dry_run=true по умолчанию), согласовать решения по хвостам и закрыть с dry_run=false' },
    ],
  },
  {
    id: 'product-release-lifecycle',
    title: 'Собрать, запустить и выпустить релиз продукта',
    goal: 'Оценить риски и загрузку, собрать состав релиза, запустить с фиксацией плана и безопасно закрыть выпуск с переносом хвостов.',
    steps: [
      { tool: 'dev_project_overview', note: 'проверить состояние проекта, задачи требующие внимания и этапы выкладки' },
      { tool: 'dev_people_load', note: 'увидеть перегруженных и свободных участников перед набором релиза' },
      { tool: 'list_releases', note: 'посмотреть текущие черновики, активные и выпущенные релизы продукта' },
      { tool: 'create_release', note: 'создать черновик релиза с версией, целью и сроком (можно сначала с dry_run=true)' },
      { tool: 'add_task_to_release', note: 'наполнить релиз задачами (для уже запущенного — с обязательным reason)' },
      { tool: 'get_release', note: 'проверить готовность паспорта, прогноз (p50/p85) и риски (блокеры, неоценённые, возвраты)' },
      { tool: 'launch_release', note: 'запустить релиз (доступно ответственному за релиз, владельцу продукта или администратору)' },
      { tool: 'close_release', note: 'проверить открытые задачи через dry_run=true, затем выпустить с carryoverReleaseId (другой релиз или null в бэклог)' },
    ],
  },
];

function escapeCell(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n+/g, ' ').trim();
}

function formatSchemaType(schema: Record<string, unknown>): string {
  if (Array.isArray(schema.enum)) {
    const vals = schema.enum.map((v) => `\`${String(v)}\``).join(' \\| ');
    return vals;
  }
  if (Array.isArray(schema.oneOf)) {
    return (schema.oneOf as Array<Record<string, unknown>>)
      .map((branch) => formatSchemaType(branch))
      .join(' \\| ');
  }
  const rawType = schema.type;
  if (Array.isArray(rawType)) {
    return rawType.map(String).join(' \\| ');
  }
  if (rawType === 'array') {
    const items = schema.items && typeof schema.items === 'object' ? (schema.items as Record<string, unknown>) : null;
    const itemType = items ? formatSchemaType(items) : 'any';
    return `array<${itemType}>`;
  }
  if (typeof rawType === 'string') return rawType;
  return 'any';
}

function schemaProperties(schema: JsonSchema): Record<string, Record<string, unknown>> {
  const props = schema.properties;
  if (!props || typeof props !== 'object' || Array.isArray(props)) return {};
  return props as Record<string, Record<string, unknown>>;
}

function schemaRequired(schema: JsonSchema): ReadonlySet<string> {
  const req = schema.required;
  if (!Array.isArray(req)) return new Set();
  return new Set(req.filter((x): x is string => typeof x === 'string'));
}

function safetyBadge(tool: McpTool, readOnly: boolean): string {
  const props = schemaProperties(withIdempotencySchema(tool.inputSchema, readOnly));
  const parts: string[] = [];
  if (DEFAULT_DRY_RUN_TOOLS.has(tool.name)) parts.push('`dry_run` (по ум. `true`)');
  else if ('dry_run' in props) parts.push('`dry_run`');
  if ('idempotencyKey' in props) parts.push('`idempotencyKey`');
  return parts.length > 0 ? parts.join(', ') : '—';
}

function accessLabel(entry: KeyToolEntry): string {
  if (ACTIVITY_KEY_TOOLS.has(entry.name)) return 'только явно (админ)';
  if (MAIL_KEY_TOOLS.has(entry.name)) return 'только явно';
  if (entry.byDefault) return 'по умолчанию';
  return 'по выбору ключа';
}

/** Собрать полный Markdown-справочник MCP из текущего кода. */
export function renderMcpReference(): string {
  const catalog = keyToolCatalog();
  const toolsByName = new Map<string, McpTool>(tools.map((t) => [t.name, t]));
  const lines: string[] = [];

  lines.push('<!-- Автогенерация из apps/api/src/mcp/tools.ts и key-policy.ts. Не править вручную: pnpm mcp:docs -->');
  lines.push('# Справочник инструментов MCP');
  lines.push('');
  lines.push(
    `Всего инструментов в сервере: **${catalog.length}**. `
    + 'Справочник собирается напрямую из кода (`pnpm mcp:docs`) и сверяется в CI (`reference-sync.test.ts`).',
  );
  lines.push('');
  lines.push('## Общие правила безопасности и повторов');
  lines.push('');
  lines.push('- **Пробный прогон (`dry_run`):** массовые и необратимые операции (`bulk_set_estimate`, `close_sprint`, `mail_update_messages`, `mail_apply_rule`) по умолчанию запускаются с `dry_run=true` — сначала возвращают расчёт без изменений, запись идёт только при `dry_run=false`. Инструменты `set_status`, `triage_record`, `sprint_assign`, `sprint_remove`, `create_release`, `add_task_to_release`, `move_release_task`, `launch_release`, `close_release`, `wiki_restore_revision` также поддерживают `dry_run=true` для предпросмотра.');
  lines.push('- **Защита от повтора (`idempotencyKey`):** на любой мутирующий вызов можно передать аргумент `idempotencyKey` (или HTTP-заголовок `Idempotency-Key` / `X-Idempotency-Key`). Повтор с тем же ключом и теми же аргументами в течение 24 часов возвращает прежний ответ без создания дубля; тот же ключ с другими аргументами возвращает ошибку `idempotency_conflict`.');
  lines.push('- **Структурированные ошибки:** при ошибке JSON-RPC в `error.data` приходят машинно-читаемые поля `code`, `missing` (чего не хватает), `allowed` (допустимые значения) и `hint` (следующий шаг).');
  lines.push('');

  lines.push('## Короткие сценарии для агентов');
  lines.push('');
  for (const scenario of MCP_AGENT_SCENARIOS) {
    lines.push(`### ${scenario.title}`);
    lines.push('');
    lines.push(`**Цель:** ${scenario.goal}`);
    lines.push('');
    scenario.steps.forEach((step, idx) => {
      lines.push(`${idx + 1}. \`${step.tool}\` — ${step.note}`);
    });
    lines.push('');
  }

  lines.push('## Сводная таблица инструментов');
  lines.push('');
  for (const group of KEY_TOOL_GROUPS) {
    const entries = catalog.filter((e) => e.group === group.key);
    if (entries.length === 0) continue;
    lines.push(`### ${group.name}`);
    lines.push('');
    lines.push('| Инструмент | Режим | Доступ ключа | Защита | Назначение |');
    lines.push('|---|---|---|---|---|');
    for (const entry of entries) {
      const tool = toolsByName.get(entry.name);
      const mode = entry.readOnly ? 'чтение' : 'запись';
      const safety = tool ? safetyBadge(tool, entry.readOnly) : '—';
      lines.push(`| \`${entry.name}\` | ${mode} | ${accessLabel(entry)} | ${safety} | ${escapeCell(entry.description)} |`);
    }
    lines.push('');
  }

  lines.push('## Параметры инструментов');
  lines.push('');
  for (const group of KEY_TOOL_GROUPS) {
    const entries = catalog.filter((e) => e.group === group.key);
    if (entries.length === 0) continue;
    lines.push(`### ${group.name}`);
    lines.push('');
    for (const entry of entries) {
      const tool = toolsByName.get(entry.name);
      if (!tool) continue;
      lines.push(`#### \`${tool.name}\``);
      lines.push('');
      lines.push(tool.description);
      lines.push('');
      const effectiveSchema = withIdempotencySchema(tool.inputSchema, entry.readOnly);
      const props = schemaProperties(effectiveSchema);
      const req = schemaRequired(effectiveSchema);
      const propNames = Object.keys(props);
      if (propNames.length === 0) {
        lines.push('_Без параметров._');
        lines.push('');
        continue;
      }
      lines.push('| Поле | Тип | Обяз. | Описание |');
      lines.push('|---|---|---|---|');
      for (const name of propNames) {
        const schema = props[name] ?? {};
        const typeStr = formatSchemaType(schema);
        const requiredMark = req.has(name) ? 'да' : 'нет';
        const desc = typeof schema.description === 'string' && schema.description.trim()
          ? escapeCell(schema.description)
          : '—';
        lines.push(`| \`${name}\` | ${typeStr} | ${requiredMark} | ${desc} |`);
      }
      lines.push('');
    }
  }

  return `${lines.join('\n').trimEnd()}\n`;
}
