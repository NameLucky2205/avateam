import type { Role } from '../auth/sessions.js';
import { tools } from './tools.js';

export type KeyRoleLimit = 'member' | 'admin';
export interface KeyPolicy { roleLimit: KeyRoleLimit; allowedTools: string[]; }

/** Инструменты, которые ничего не меняют. */
export const READ_ONLY_KEY_TOOLS = [
  'list_object_types','list_records','get_record','search_records','my_tasks',
  'list_record_deadlines','get_deal_funnel','contract_list',
  'list_mentions','list_boards','board_cards','list_users','get_dev_forecast','list_bug_reports','bug_report_comments',
  'mail_list_mailboxes','mail_list_folders','mail_list_messages','mail_get_message','mail_list_rules',
  'list_user_activity',
  'wiki_search','wiki_get','wiki_tree','wiki_revisions','wiki_comments',
  'list_links','list_attachments','list_inbox',
  'get_backlog','list_sprints','get_task_code_path','get_project_code_path',
  'list_releases','get_release',
  'dev_report_summary','dev_people_load','dev_project_overview',
  'list_mcp_action_log',
] as const;

export const READ_ONLY_KEY_TOOL_SET: ReadonlySet<string> = new Set(READ_ONLY_KEY_TOOLS);

/**
 * Почта личная: её инструменты выдаются ключу только явно. Ни новый ключ по
 * умолчанию, ни старый ключ без списка (NULL — «все инструменты») их не
 * получают — иначе ключ, выданный ради задач, читал бы переписку владельца.
 */
export const MAIL_KEY_TOOLS: ReadonlySet<string> = new Set(tools.filter(t => t.name.startsWith('mail_')).map(t => t.name));

/**
 * Журнал входов и посещений сотрудников — персональные данные: как и почта,
 * выдаётся ключу только явно и не достаётся старому ключу без списка.
 */
export const ACTIVITY_KEY_TOOLS: ReadonlySet<string> = new Set(['list_user_activity']);

/** Инструменты, которые ключ получает только по явному выбору. */
const EXPLICIT_KEY_TOOLS: ReadonlySet<string> = new Set([...MAIL_KEY_TOOLS, ...ACTIVITY_KEY_TOOLS]);

/** Набор нового ключа по умолчанию: только чтение, без почты и журнала активности. */
export const DEFAULT_KEY_TOOLS: readonly string[] = READ_ONLY_KEY_TOOLS.filter(name => !EXPLICIT_KEY_TOOLS.has(name));

export type KeyToolGroup = 'records' | 'wiki' | 'contracts' | 'planning' | 'agent' | 'bugs' | 'activity' | 'mail' | 'mail_rules';

/** Группы в окне выбора инструментов ключа — в этом порядке. */
export const KEY_TOOL_GROUPS: ReadonlyArray<{ key: KeyToolGroup; name: string }> = [
  { key:'records',name:'Записи и задачи: поиск, чтение, правка' },
  { key:'wiki',name:'Вики: дерево, поиск, чтение, правка, версии и комментарии' },
  { key:'contracts',name:'Договоры: реестр и формирование типовых' },
  { key:'planning',name:'Доски, бэклог, спринты, релизы, отчёты и путь кода' },
  { key:'agent',name:'Работа агента: поручения, время, токены, коммиты и журнал действий' },
  { key:'bugs',name:'Жучки' },
  { key:'activity',name:'Журнал входов и посещений сотрудников (администратору)' },
  { key:'mail',name:'Почта: ящики, письма, разбор' },
  { key:'mail_rules',name:'Почта: правила сортировки' },
];

const GROUP_OF: Readonly<Record<string, KeyToolGroup>> = {
  list_boards:'planning',board_cards:'planning',create_board:'planning',place_on_board:'planning',
  remove_from_board:'planning',set_assignees:'planning',list_users:'planning',get_dev_forecast:'planning',
  list_inbox:'planning',triage_record:'planning',
  get_backlog:'planning',list_sprints:'planning',set_estimate:'planning',bulk_set_estimate:'planning',
  reorder_backlog:'planning',create_sprint:'planning',update_sprint:'planning',sprint_assign:'planning',
  sprint_remove:'planning',start_sprint:'planning',close_sprint:'planning',
  get_task_code_path:'planning',get_project_code_path:'planning',
  list_releases:'planning',get_release:'planning',create_release:'planning',
  add_task_to_release:'planning',move_release_task:'planning',launch_release:'planning',close_release:'planning',
  dev_report_summary:'planning',dev_people_load:'planning',dev_project_overview:'planning',
  list_mentions:'agent',take_in_work:'agent',log_time:'agent',log_tokens:'agent',link_commit:'agent',
  list_mcp_action_log:'agent',
  list_user_activity:'activity',
};

export function keyToolGroup(name: string): KeyToolGroup {
  if (name.startsWith('mail_')) return /_rules?$/.test(name) ? 'mail_rules' : 'mail';
  if (name.startsWith('wiki_')) return 'wiki';
  if (name.includes('bug_report')) return 'bugs';
  if (name.startsWith('contract_')) return 'contracts';
  return GROUP_OF[name] ?? 'records';
}

export interface KeyToolEntry {
  name: string; description: string; readOnly: boolean; group: KeyToolGroup; groupName: string; byDefault: boolean;
}

export function keyToolCatalog(): KeyToolEntry[] {
  const readonly = new Set<string>(READ_ONLY_KEY_TOOLS);
  const byDefault = new Set(DEFAULT_KEY_TOOLS);
  const names = new Map(KEY_TOOL_GROUPS.map(g => [g.key, g.name]));
  const order = new Map(KEY_TOOL_GROUPS.map((g, i) => [g.key, i]));
  // Порядок окна выбора — по группам; внутри группы — как объявлены инструменты.
  return tools
    .map(t => ({ t, group: keyToolGroup(t.name) }))
    .sort((a, b) => (order.get(a.group) ?? 0) - (order.get(b.group) ?? 0))
    .map(({ t, group }) => ({
      name:t.name,description:t.description,readOnly:readonly.has(t.name),group,
      groupName:names.get(group) ?? group,byDefault:byDefault.has(t.name),
    }));
}

/** Новые ключи имеют явный список; NULL оставлен только старым ключам. */
export function newKeyPolicy(role: Role, input: Partial<KeyPolicy> = {}): KeyPolicy {
  const roleLimit=input.roleLimit ?? 'member';
  if (roleLimit!=='member' && roleLimit!=='admin') {
    throw Object.assign(new Error('Выберите роль ключа: участник или администратор'),{status:400});
  }
  if (role==='member' && roleLimit==='admin') {
    throw Object.assign(new Error('Роль ключа не может быть выше вашей роли'),{status:403});
  }
  return {roleLimit,allowedTools:validateKeyTools(input.allowedTools ?? [...DEFAULT_KEY_TOOLS])};
}

/** Предел длины списка инструментов ключа — тот же, что у схемы запроса. */
export const MAX_KEY_TOOLS = 200;

/**
 * Проверить список инструментов ключа — общая для выдачи и правки ключа.
 * Неизвестное имя → 400 (инструмент «на будущее» выдать нельзя); дубли убираются,
 * порядок первого вхождения сохраняется.
 */
export function validateKeyTools(requested: unknown): string[] {
  const known=new Set(tools.map(t => t.name));
  if (!Array.isArray(requested) || requested.length>MAX_KEY_TOOLS
    || requested.some(name => typeof name!=='string' || !known.has(name))) {
    throw Object.assign(new Error('Выберите инструменты из доступного списка'),{status:400});
  }
  return [...new Set(requested as string[])];
}

export function keyAllowsTool(allowedTools: readonly string[] | null, name: string): boolean {
  if (allowedTools===null) return !EXPLICIT_KEY_TOOLS.has(name);
  return allowedTools.includes(name);
}
