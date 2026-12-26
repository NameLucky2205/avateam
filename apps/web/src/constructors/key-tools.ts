import { t as tr } from '@/i18n';
// Каталог инструментов MCP-ключа на клиенте: одна логика для выдачи нового
// ключа и правки уже выданного (McpAccessConstructor.vue, KeyToolPicker.vue).

// group/groupName/byDefault — с сервера; у старого API их нет, тогда одна группа и «только чтение».
export interface KeyTool { name: string; description: string; readOnly: boolean; group?: string; groupName?: string; byDefault?: boolean; }
export interface KeyToolGroup { key: string; name: string; tools: KeyTool[]; }

/** Группы — в порядке каталога: сервер уже отсортировал инструменты по группам. */
export function groupKeyTools(tools: readonly KeyTool[]): KeyToolGroup[] {
  const groups: KeyToolGroup[] = [];
  for (const tool of tools) {
    const key = tool.group ?? 'all';
    const index = groups.findIndex(g => g.key === key);
    if (index >= 0) groups[index] = { ...groups[index]!, tools: [...groups[index]!.tools, tool] };
    else groups.push({ key, name: tool.groupName ?? tr('Инструменты'), tools: [tool] });
  }
  return groups;
}

/** Включить или снять набор имён, не трогая остальные выбранные. */
export function toggleKeyTools(selected: readonly string[], names: readonly string[], on: boolean): string[] {
  return on ? [...new Set([...selected, ...names])] : selected.filter(t => !names.includes(t));
}

/** Набор нового ключа по умолчанию: только чтение без почты. */
export function defaultKeyTools(catalog: readonly KeyTool[]): string[] {
  return catalog.filter(t => t.readOnly && (t.byDefault ?? !explicitOnly(t.name))).map(t => t.name);
}

function explicitOnly(name: string): boolean {
  return name.startsWith('mail_') || name === 'list_user_activity';
}

/**
 * Для редактора оставляем только доступные сейчас инструменты. Старые ключи без
 * списка не получают почту и журнал посещений (keyAllowsTool на сервере).
 */
export function currentKeyTools(allowedTools: readonly string[] | null, catalog: readonly KeyTool[]): string[] {
  return catalog.filter(t => allowedTools === null ? !explicitOnly(t.name) : allowedTools.includes(t.name)).map(t => t.name);
}

/** Тот же ли набор (порядок не важен). */
export function sameKeyTools(a: readonly string[], b: readonly string[]): boolean {
  const left = new Set(a);
  const right = new Set(b);
  return left.size === right.size && [...left].every(name => right.has(name));
}
