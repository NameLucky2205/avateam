import { describe, expect, it } from 'vitest';
import { isClassified, MCP_DATA_CATEGORIES, toolCategories } from './data-categories.js';
import { keyToolCatalog } from './key-policy.js';

describe('Источники данных MCP', () => {
  it('классифицирует все инструменты, неизвестные не пропускает', () => {
    expect(keyToolCatalog().filter(t => !isClassified(t.name))).toEqual([]);
    expect(isClassified('future_tool')).toBe(false);
    expect(toolCategories('future_tool')).toEqual(MCP_DATA_CATEGORIES);
  });
  it('учитывает вторичные источники в ответах и поиске', () => {
    for (const name of ['get_record','search_records','update_record','add_comment','set_status','list_mentions']) {
      expect(toolCategories(name)).toEqual(expect.arrayContaining(['mail','attachments','commercial','records','development']));
    }
    expect(toolCategories('list_user_activity')).toEqual(expect.arrayContaining(['activity','commercial','records','development']));
    expect(toolCategories('list_mcp_action_log')).toEqual(MCP_DATA_CATEGORIES);
    expect(toolCategories('contract_list')).toContain('attachments');
    expect(toolCategories('mail_get_message')).toContain('mail');
    expect(toolCategories('my_tasks')).not.toContain('commercial');
    expect(toolCategories('wiki_get')).toContain('wiki');
  });
});
