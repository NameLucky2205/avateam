// Автогенератор справочника MCP-инструментов и агентских сценариев (GitLab #459).
//
// Единственный источник правды — живой реестр tools.ts и политика ключей key-policy.ts.
// Вывод полностью детерминирован (без дат и локальных путей), чтобы CI-тест
// reference-sync.test.ts ловил любое расхождение между кодом и docs/agent/mcp-tools.md.
import { i18n, t, type Locale } from '@avateam/shared';
import { tools, type JsonSchema, type McpTool } from './tools.js';
import {
  ACTIVITY_KEY_TOOLS,
  KEY_TOOL_GROUPS,
  keyToolCatalog,
  MAIL_KEY_TOOLS,
  type KeyToolEntry,
} from './key-policy.js';
import { DEFAULT_DRY_RUN_TOOLS, withIdempotencySchema } from './idempotency.js';
import { SANDBOX_DEFAULTS } from './code-sandbox.js';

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
    title: i18n('Разобрать входящие'),
    goal: i18n('Найти неразобранные задачи без приоритета, модуля или исполнителя, отсеять дубли и разложить по работе.'),
    steps: [
      { tool: 'list_inbox', note: i18n('получить список неразобранных записей (с фильтром по projectId при необходимости)') },
      { tool: 'search_records', note: i18n('проверить, нет ли уже открытого дубля по теме') },
      { tool: 'get_record', note: i18n('прочитать карточку, контекст и историю перед решением') },
      { tool: 'triage_record', note: i18n('принять (accept), отклонить (reject) или связать дубликат (duplicate) с обязательным reason; при сомнении сначала с dry_run=true') },
      { tool: 'set_estimate', note: i18n('выставить оценку в очках, если принятая задача готова к планированию') },
    ],
  },
  {
    id: 'task-to-prod',
    title: i18n('Провести задачу до прода'),
    goal: i18n('Взять задачу в работу, зафиксировать код и результат, убедиться что правка доехала до прода и закрыть задачу.'),
    steps: [
      { tool: 'get_backlog', note: i18n('выбрать задачу по приоритету очереди бэклога и проверить её оценку') },
      { tool: 'sprint_assign', note: i18n('взять задачу в спринт доски (при необходимости)') },
      { tool: 'take_in_work', note: i18n('зафиксировать старт работы, перевести задачу в работу и погасить упоминание') },
      { tool: 'link_commit', note: i18n('привязать коммит, если правка сделана в репозитории без вебхука') },
      { tool: 'get_task_code_path', note: i18n('проверить ветку, MR, пайплайн и флаг onProd (доехал ли код до прода)') },
      { tool: 'add_task_result', note: i18n('записать проверяемый итог выполнения задачи') },
      { tool: 'log_time', note: i18n('отметить затраченные минуты') },
      { tool: 'log_tokens', note: i18n('отметить расход токенов') },
      { tool: 'set_status', note: i18n('закрыть задачу (при наличии подзадач сначала проверить через dry_run=true)') },
    ],
  },
  {
    id: 'sprint-and-release',
    title: i18n('Собрать и закрыть спринт, проверить выпуск'),
    goal: i18n('Оценить очередь, собрать и запустить спринт, отследить выкладку и безопасно закрыть спринт с решениями по хвостам.'),
    steps: [
      { tool: 'get_backlog', note: i18n('прочитать бэклог, вехи, ёмкость открытых спринтов и скорость команды (velocity)') },
      { tool: 'bulk_set_estimate', note: i18n('оценить пачку однотипных задач (сначала dry_run=true по умолчанию, затем dry_run=false)') },
      { tool: 'reorder_backlog', note: i18n('выстроить верх очереди перед наполнением спринта') },
      { tool: 'create_sprint', note: i18n('создать запланированный спринт с датами, целью и ёмкостью') },
      { tool: 'sprint_assign', note: i18n('набрать задачи в спринт (или убрать лишние через sprint_remove)') },
      { tool: 'start_sprint', note: i18n('запустить спринт после заполнения дат, цели и ёмкости') },
      { tool: 'get_project_code_path', note: i18n('проверить, что уже на проде (onProd) и что влито, но ждёт выкладки (waitingDeploy)') },
      { tool: 'close_sprint', note: i18n('выполнить предпросмотр закрытия (dry_run=true по умолчанию), согласовать решения по хвостам и закрыть с dry_run=false') },
    ],
  },
  {
    id: 'product-release-lifecycle',
    title: i18n('Собрать, запустить и выпустить релиз продукта'),
    goal: i18n('Оценить риски и загрузку, собрать состав релиза, запустить с фиксацией плана и безопасно закрыть выпуск с переносом хвостов.'),
    steps: [
      { tool: 'dev_project_overview', note: i18n('проверить состояние проекта, задачи требующие внимания и этапы выкладки') },
      { tool: 'dev_people_load', note: i18n('увидеть перегруженных и свободных участников перед набором релиза') },
      { tool: 'list_releases', note: i18n('посмотреть текущие черновики, активные и выпущенные релизы продукта') },
      { tool: 'create_release', note: i18n('создать черновик релиза с версией, целью и сроком (можно сначала с dry_run=true)') },
      { tool: 'add_task_to_release', note: i18n('наполнить релиз задачами (для уже запущенного — с обязательным reason)') },
      { tool: 'get_release', note: i18n('проверить готовность паспорта, прогноз (p50/p85) и риски (блокеры, неоценённые, возвраты)') },
      { tool: 'launch_release', note: i18n('запустить релиз (доступно ответственному за релиз, владельцу продукта или администратору)') },
      { tool: 'close_release', note: i18n('проверить открытые задачи через dry_run=true, затем выпустить с carryoverReleaseId (другой релиз или null в бэклог)') },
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

function safetyBadge(tool: McpTool, readOnly: boolean, locale: Locale): string {
  const props = schemaProperties(withIdempotencySchema(tool.inputSchema, readOnly));
  const parts: string[] = [];
  if (DEFAULT_DRY_RUN_TOOLS.has(tool.name)) parts.push(t('`dry_run` (по ум. `true`)', undefined, locale));
  else if ('dry_run' in props) parts.push('`dry_run`');
  if ('idempotencyKey' in props) parts.push('`idempotencyKey`');
  return parts.length > 0 ? parts.join(', ') : '—';
}

function accessLabel(entry: KeyToolEntry, locale: Locale): string {
  if (ACTIVITY_KEY_TOOLS.has(entry.name)) return t('только явно (админ)', undefined, locale);
  if (MAIL_KEY_TOOLS.has(entry.name)) return t('только явно', undefined, locale);
  if (entry.byDefault) return t('по умолчанию', undefined, locale);
  return t('по выбору ключа', undefined, locale);
}

/** Собрать полный Markdown-справочник MCP из текущего кода. */
export function renderMcpReference(locale: Locale = 'ru'): string {
  const tr = (text: string, params?: Record<string, string | number>): string => t(text, params, locale);
  const catalog = keyToolCatalog();
  const toolsByName = new Map<string, McpTool>(tools.map((tool) => [tool.name, tool]));
  const lines: string[] = [];

  lines.push(tr('<!-- Автогенерация из apps/api/src/mcp/tools.ts и key-policy.ts. Не править вручную: pnpm mcp:docs -->'));
  lines.push(`# ${tr('Справочник инструментов MCP')}`);
  lines.push('');
  lines.push(
    tr(
      'Всего инструментов в сервере: **{count}**. Справочник собирается напрямую из кода (`pnpm mcp:docs`) и сверяется в CI (`reference-sync.test.ts`).',
      { count: catalog.length },
    ),
  );
  lines.push('');
  lines.push(`## ${tr('Общие правила безопасности и повторов')}`);
  lines.push('');
  lines.push(
    tr(
      '- **Пробный прогон (`dry_run`):** массовые и необратимые операции (`bulk_set_estimate`, `close_sprint`, `mail_update_messages`, `mail_apply_rule`) по умолчанию запускаются с `dry_run=true` — сначала возвращают расчёт без изменений, запись идёт только при `dry_run=false`. Инструменты `set_status`, `triage_record`, `sprint_assign`, `sprint_remove`, `create_release`, `add_task_to_release`, `move_release_task`, `launch_release`, `close_release`, `wiki_restore_revision` также поддерживают `dry_run=true` для предпросмотра.',
    ),
  );
  lines.push(
    tr(
      '- **Защита от повтора (`idempotencyKey`):** на любой мутирующий вызов можно передать аргумент `idempotencyKey` (или HTTP-заголовок `Idempotency-Key` / `X-Idempotency-Key`). Повтор с тем же ключом и теми же аргументами в течение 24 часов возвращает прежний ответ без создания дубля; тот же ключ с другими аргументами возвращает ошибку `idempotency_conflict`.',
    ),
  );
  lines.push(
    tr(
      '- **Структурированные ошибки:** при ошибке JSON-RPC в `error.data` приходят машинно-читаемые поля `code`, `missing` (чего не хватает), `allowed` (допустимые значения) и `hint` (следующий шаг).',
    ),
  );
  lines.push('');
  lines.push('## MCP Code Mode (`POST /api/mcp?mode=code`)');
  lines.push('');
  lines.push(tr('- **Включение:** передайте query-параметр `?mode=code` или HTTP-заголовок `X-MCP-Mode: code` (обычный `POST /api/mcp` остаётся полностью обратно совместимым).'));
  lines.push(
    tr(
      '- **Экономия контекста (>95% токенов):** `tools/list` в Code Mode возвращает ровно **2 инструмента** (`search_tools` и `execute`, ~2 КБ JSON) вместо полного каталога из {count} инструментов.',
      { count: catalog.length },
    ),
  );
  lines.push(tr('- **`search_tools`:** поиск инструментов (и подключённых навыков) по запросу, группе или флагу `readOnlyOnly`. Фильтрация по `allowedTools`, `mcp_access_policy` и редакции выполняется до поиска и подсчёта — скрытые инструменты никогда не раскрываются.'));
  lines.push(tr('- **`execute`:** запуск тела async JS-функции в одноразовой изолированной WebAssembly-песочнице QuickJS (без доступа к сети, ФС, `process.env` и Node API). Внутри доступны `await erp.call(tool, args)`, `erp.tools`, `console.log` и навыки `erp.listSkills()` / `erp.runSkill()`. При `dryRun: true` чтение работает штатно, write-инструменты с `dry_run` принудительно получают `dry_run: true`, а остальные write-вызовы отклоняются (403).'));
  lines.push(
    tr(
      '- **Лимиты QuickJS-WASM:** память {memMb} МБ (макс. {maxMemMb} МБ), стек {stackKb} КБ, таймаут {timeoutS} с (макс. {maxTimeoutS} с), до {maxCalls} вызовов `erp.call` (макс. {maxAllowedCalls}), размер кода и результата до {maxResultKb} КБ, логи до {maxLogKb} КБ.',
      {
        memMb: Math.round(SANDBOX_DEFAULTS.memoryLimitBytes / (1024 * 1024)),
        maxMemMb: Math.round(SANDBOX_DEFAULTS.maxMemoryLimitBytes / (1024 * 1024)),
        stackKb: Math.round(SANDBOX_DEFAULTS.maxStackSizeBytes / 1024),
        timeoutS: SANDBOX_DEFAULTS.timeoutMs / 1000,
        maxTimeoutS: SANDBOX_DEFAULTS.maxTimeoutMs / 1000,
        maxCalls: SANDBOX_DEFAULTS.maxToolCalls,
        maxAllowedCalls: SANDBOX_DEFAULTS.maxAllowedToolCalls,
        maxResultKb: Math.round(SANDBOX_DEFAULTS.maxResultBytes / 1024),
        maxLogKb: Math.round(SANDBOX_DEFAULTS.maxLogBytes / 1024),
      },
    ),
  );
  lines.push(tr('- **Единая безопасность и аудит:** каждый вызов `erp.call(...)` проходит тот же конвейер `invokeMcpTool` (редакция, права ключа, RBAC, PostgreSQL RLS, `idempotencyKey` и запись в `mcp_action_log`), что и прямой MCP-вызов; сам запуск логируется как `code_execute` / `code_search_tools`.'));
  lines.push('');

  lines.push(`## ${tr('Короткие сценарии для агентов')}`);
  lines.push('');
  for (const scenario of MCP_AGENT_SCENARIOS) {
    lines.push(`### ${tr(scenario.title)}`);
    lines.push('');
    lines.push(`**${tr('Цель:')}** ${tr(scenario.goal)}`);
    lines.push('');
    scenario.steps.forEach((step, idx) => {
      lines.push(`${idx + 1}. \`${step.tool}\` — ${tr(step.note)}`);
    });
    lines.push('');
  }

  lines.push(`## ${tr('Сводная таблица инструментов')}`);
  lines.push('');
  for (const group of KEY_TOOL_GROUPS) {
    const entries = catalog.filter((e) => e.group === group.key);
    if (entries.length === 0) continue;
    lines.push(`### ${tr(group.name)}`);
    lines.push('');
    lines.push(
      `| ${tr('Инструмент')} | ${tr('Режим')} | ${tr('Доступ ключа')} | ${tr('Защита')} | ${tr('Назначение')} |`,
    );
    lines.push('|---|---|---|---|---|');
    for (const entry of entries) {
      const tool = toolsByName.get(entry.name);
      const mode = entry.readOnly ? tr('чтение') : tr('запись');
      const safety = tool ? safetyBadge(tool, entry.readOnly, locale) : '—';
      lines.push(`| \`${entry.name}\` | ${mode} | ${accessLabel(entry, locale)} | ${safety} | ${escapeCell(tr(entry.description))} |`);
    }
    lines.push('');
  }

  lines.push(`## ${tr('Параметры инструментов')}`);
  lines.push('');
  for (const group of KEY_TOOL_GROUPS) {
    const entries = catalog.filter((e) => e.group === group.key);
    if (entries.length === 0) continue;
    lines.push(`### ${tr(group.name)}`);
    lines.push('');
    for (const entry of entries) {
      const tool = toolsByName.get(entry.name);
      if (!tool) continue;
      lines.push(`#### \`${tool.name}\``);
      lines.push('');
      lines.push(tr(tool.description));
      lines.push('');
      const effectiveSchema = withIdempotencySchema(tool.inputSchema, entry.readOnly);
      const props = schemaProperties(effectiveSchema);
      const req = schemaRequired(effectiveSchema);
      const propNames = Object.keys(props);
      if (propNames.length === 0) {
        lines.push(`_${tr('Без параметров.')}_`);
        lines.push('');
        continue;
      }
      lines.push(`| ${tr('Поле')} | ${tr('Тип')} | ${tr('Обяз.')} | ${tr('Описание')} |`);
      lines.push('|---|---|---|---|');
      for (const name of propNames) {
        const schema = props[name] ?? {};
        const typeStr = formatSchemaType(schema);
        const requiredMark = req.has(name) ? tr('да') : tr('нет');
        const desc = typeof schema.description === 'string' && schema.description.trim()
          ? escapeCell(tr(schema.description))
          : '—';
        lines.push(`| \`${name}\` | ${typeStr} | ${requiredMark} | ${desc} |`);
      }
      lines.push('');
    }
  }

  return `${lines.join('\n').trimEnd()}\n`;
}
