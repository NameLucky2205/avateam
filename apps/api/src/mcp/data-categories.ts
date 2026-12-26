// Запрет касается источника данных. Общие операции, которые могут вернуть
// запрещённую категорию, выключаются целиком, до вызова обработчика и кеша.
export const MCP_DATA_CATEGORIES = [
  'mail', 'records', 'commercial', 'wiki', 'activity', 'attachments', 'development',
] as const;
type Category = typeof MCP_DATA_CATEGORIES[number];

const mixedRecords = [
  'list_object_types', 'list_records', 'get_record', 'search_records', 'list_record_deadlines',
  'create_record', 'update_record', 'set_page', 'add_comment', 'set_status', 'set_assignees',
  'list_mentions', 'list_inbox', 'triage_record', 'list_links', 'link_records', 'unlink_records',
  'list_attachments', 'attach_file', 'take_in_work', 'log_time', 'log_tokens','link_commit',
  'list_boards', 'board_cards', 'place_on_board', 'remove_from_board', 'create_board',
  'add_task_result',
];
const dev = [
  'get_dev_forecast', 'get_backlog', 'list_sprints', 'set_estimate', 'bulk_set_estimate',
  'reorder_backlog', 'create_sprint', 'update_sprint', 'sprint_assign', 'sprint_remove',
  'start_sprint', 'close_sprint', 'get_task_code_path', 'get_project_code_path', 'list_releases',
  'get_release', 'create_release', 'add_task_to_release', 'move_release_task', 'launch_release',
  'close_release', 'dev_report_summary', 'dev_people_load', 'dev_project_overview',
];
const sources = new Map<string, Category[]>();
function classify(names: string[], ...categories: Category[]): void {
  for (const name of names) {
    sources.set(name, [...(sources.get(name) ?? []), ...categories]);
  }
}
classify(mixedRecords, 'records', 'commercial', 'development');
classify(dev, 'records', 'development');
classify(['my_tasks'], 'records', 'development');
classify(['contract_list', 'contract_create', 'get_deal_funnel'], 'commercial', 'records');
// Лента карточки содержит копии писем и сведения о файлах. Операции записи
// также могут возвращать полную карточку после изменения.
classify(['get_record', 'search_records', 'create_record', 'update_record', 'set_status',
  'add_comment', 'list_mentions', 'list_records', 'board_cards'], 'mail', 'attachments');
classify(['attach_file', 'list_attachments', 'contract_create',
  'contract_list', 'add_task_result', 'list_bug_reports', 'bug_report_comments'], 'attachments');
classify(['list_user_activity'], 'activity', 'commercial', 'records', 'development', 'mail', 'wiki');
// Сводки журнала содержат в т.ч. названия, аргументы и запросы из других разделов.
classify(['list_mcp_action_log'], ...MCP_DATA_CATEGORIES);
classify(['list_bug_reports', 'bug_report_comments', 'comment_bug_report', 'resolve_bug_report'], 'development');
classify(['list_users']); // Справочник сотрудников регулируется отдельным разрешением инструмента.
classify(['mail_list_mailboxes', 'mail_list_folders', 'mail_list_messages', 'mail_get_message',
  'mail_update_messages', 'mail_list_rules', 'mail_create_rule', 'mail_update_rule',
  'mail_delete_rule', 'mail_apply_rule'], 'mail');
classify(['mail_get_message', 'mail_list_messages'], 'attachments');
classify(['wiki_search', 'wiki_get', 'wiki_create', 'wiki_update', 'wiki_tree', 'wiki_move_page',
  'wiki_archive_page', 'wiki_revisions', 'wiki_restore_revision', 'wiki_comments', 'wiki_add_comment'], 'wiki');

export function toolCategories(name: string): string[] {
  // Неизвестный инструмент резервирует все категории. До классификации шлюз его не выдаст.
  return [...(sources.get(name) ?? MCP_DATA_CATEGORIES)];
}

export function isClassified(name: string): boolean {
  return sources.has(name);
}
