import { describe,expect,it } from 'vitest';
import { keyAllowsTool,keyToolCatalog,newKeyPolicy,validateKeyTools,ACTIVITY_KEY_TOOLS,DEFAULT_KEY_TOOLS,KEY_TOOL_GROUPS,MAIL_KEY_TOOLS,MAX_KEY_TOOLS } from './key-policy.js';

describe('политика нового MCP-ключа',() => {
  it('по умолчанию выдаёт роль участника и только чтение, без будущих инструментов',() => {
    const policy=newKeyPolicy('owner');
    expect(policy.roleLimit).toBe('member');
    expect(policy.allowedTools).toEqual([...DEFAULT_KEY_TOOLS]);
    expect(policy.allowedTools.some(t => t.startsWith('mail_'))).toBe(false);
    expect(keyAllowsTool(policy.allowedTools,'create_record')).toBe(false);
    expect(keyAllowsTool(policy.allowedTools,'future_tool')).toBe(false);
    const known=new Set(keyToolCatalog().map(t => t.name));
    expect(policy.allowedTools.every(t => known.has(t))).toBe(true);
  });
  it('не разрешает участнику выдавать административную роль',() => {
    expect(() => newKeyPolicy('member',{roleLimit:'admin'})).toThrow('выше вашей роли');
    expect(newKeyPolicy('owner',{roleLimit:'admin'}).roleLimit).toBe('admin');
  });
  it('отвергает неизвестный инструмент и удаляет дубли',() => {
    expect(() => newKeyPolicy('admin',{allowedTools:['future_tool']})).toThrow('из доступного списка');
    expect(newKeyPolicy('admin',{allowedTools:['get_record','get_record']}).allowedTools).toEqual(['get_record']);
  });
  it('общая проверка списка: дубли убирает, неизвестное и не-строки отвергает',() => {
    expect(validateKeyTools(['list_boards','get_record','list_boards'])).toEqual(['list_boards','get_record']);
    expect(() => validateKeyTools(['get_record','future_tool'])).toThrow('из доступного списка');
    expect(() => validateKeyTools([42])).toThrow('из доступного списка');
    expect(() => validateKeyTools('get_record')).toThrow('из доступного списка');
    expect(() => validateKeyTools(Array(MAX_KEY_TOOLS+1).fill('get_record'))).toThrow('из доступного списка');
    expect(validateKeyTools([])).toEqual([]);
  });
  it('пустой список запрещает всё; NULL только у старого ключа наследует доступ',() => {
    const policy=newKeyPolicy('owner',{allowedTools:[]});
    expect(keyAllowsTool(policy.allowedTools,'get_record')).toBe(false);
    expect(keyAllowsTool(null,'get_record')).toBe(true);
  });
});

describe('почта в политике ключа',() => {
  it('старый ключ без списка получает всё, кроме почты; почту выдают только явно',() => {
    expect(MAIL_KEY_TOOLS.size).toBeGreaterThanOrEqual(10);
    expect(keyAllowsTool(null,'mail_list_messages')).toBe(false);
    expect(keyAllowsTool(null,'set_status')).toBe(true);
    expect(keyAllowsTool(['mail_list_messages'],'mail_list_messages')).toBe(true);
  });
  it('каталог: у каждого инструмента известная группа, по умолчанию — только чтение без почты',() => {
    const groups=new Set(KEY_TOOL_GROUPS.map(g => g.key));
    const catalog=keyToolCatalog();
    expect(catalog.every(t => groups.has(t.group))).toBe(true);
    expect(catalog.filter(t => t.byDefault).every(t => t.readOnly && t.group!=='mail' && t.group!=='mail_rules')).toBe(true);
    expect(catalog.find(t => t.name==='mail_update_messages')).toMatchObject({ group:'mail',readOnly:false,byDefault:false });
    expect(catalog.find(t => t.name==='mail_apply_rule')?.group).toBe('mail_rules');
  });
});

describe('журнал активности в политике ключа',() => {
  it('только явно: ни в наборе по умолчанию, ни у старого ключа без списка',() => {
    expect(ACTIVITY_KEY_TOOLS.has('list_user_activity')).toBe(true);
    expect(DEFAULT_KEY_TOOLS).not.toContain('list_user_activity');
    expect(newKeyPolicy('owner').allowedTools).not.toContain('list_user_activity');
    expect(keyAllowsTool(null,'list_user_activity')).toBe(false);
    expect(keyAllowsTool(['list_user_activity'],'list_user_activity')).toBe(true);
    expect(validateKeyTools(['list_user_activity'])).toEqual(['list_user_activity']);
  });
  it('в каталоге — только чтение, своя группа, не по умолчанию',() => {
    expect(keyToolCatalog().find(t => t.name==='list_user_activity'))
      .toMatchObject({ group:'activity',readOnly:true,byDefault:false });
  });
});

describe('инструменты бэклога, спринтов и пути кода в политике ключа (#452, #454)', () => {
  it('чтение (get_backlog, list_sprints, get_task_code_path, get_project_code_path) входит в набор по умолчанию', () => {
    for (const name of ['get_backlog', 'list_sprints', 'get_task_code_path', 'get_project_code_path']) {
      expect(DEFAULT_KEY_TOOLS).toContain(name);
      expect(keyToolCatalog().find(t => t.name === name))
        .toMatchObject({ group: 'planning', readOnly: true, byDefault: true });
    }
  });

  it('мутации бэклога и спринтов выдаются ключу только явно', () => {
    for (const name of ['set_estimate', 'bulk_set_estimate', 'reorder_backlog', 'create_sprint', 'update_sprint', 'sprint_assign', 'sprint_remove', 'start_sprint', 'close_sprint']) {
      expect(DEFAULT_KEY_TOOLS).not.toContain(name);
      expect(keyToolCatalog().find(t => t.name === name))
        .toMatchObject({ group: 'planning', readOnly: false, byDefault: false });
    }
  });
});
