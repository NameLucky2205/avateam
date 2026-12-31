import { beforeEach, describe, expect, it, vi } from 'vitest';
const { chat, getRecord } = vi.hoisted(() => ({ chat: vi.fn(), getRecord: vi.fn() }));
vi.mock('../src/ai/provider.js', async original => ({ ...await original<object>(), getAiProvider: () => ({ chat }) }));
vi.mock('../src/records.js', async original => ({ ...await original<object>(), getRecord }));
vi.mock('../src/ai/assistant-invoke.js', async original => ({
  ...await original<object>(),
  invokeAssistantTool: async (name: string, args: Record<string, unknown>, viewer: unknown) => {
    if (name !== 'get_record') throw new Error('unexpected tool ' + name);
    const rec = await getRecord(Number(args.id), viewer);
    if (!rec) throw Object.assign(new Error('Запись не найдена'), { status: 404 });
    return rec;
  },
}));
import { runAiAgent } from '../src/ai/agents.js';
const viewer = { userId:17, role:'member' as const, isStaff:true };
const reference = { id:60225, title:'Проверка завершения', objectTypeKey:'task', statusName:'Выполнена' };
beforeEach(() => { chat.mockReset(); getRecord.mockReset(); });
describe('assistant record navigation', () => {
  it('corrects an invented URL and preserves the record card on a follow-up', async () => {
    getRecord.mockResolvedValue(reference);
    chat.mockResolvedValue({ text:'Вот ссылка: https://invented.example.com/tracker/record/60225' });
    const result = await runAiAgent('Как перейти из чата к этой задаче?',viewer,{history:[
      {role:'assistant',content:'Нашёл задачу 60225',references:[reference]},
    ]});
    expect(getRecord).toHaveBeenCalledWith(60225,viewer);
    expect(result.text).toBe('Вот ссылка: #60225');
    expect(result.references).toEqual([reference]);
    expect(chat.mock.calls[0][0].messages[0].content).toContain('Не придумывай домен');
  });
  it('does not restore a record card after access was lost', async () => {
    getRecord.mockResolvedValue(null);
    chat.mockResolvedValue({text:'Проверьте доступ к задаче.'});
    const result = await runAiAgent('Как открыть?',viewer,{history:[{role:'assistant',content:'Нашёл',references:[reference]}]});
    expect(result.references).toBeUndefined();
  });
  it('corrects the first answer after a real read tool', async () => {
    getRecord.mockResolvedValue(reference);
    chat.mockResolvedValueOnce({text:'',toolCalls:[{id:'read',name:'get_record',arguments:{id:60225}}]})
      .mockResolvedValueOnce({text:'[Задача](https://wrong.test/record/60225)'});
    const result = await runAiAgent('Найди задачу 60225',viewer);
    expect(result.text).toBe('#60225');
    expect(result.references?.[0]?.id).toBe(60225);
  });
});
