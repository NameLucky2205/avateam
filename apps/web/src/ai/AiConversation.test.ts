// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref } from 'vue';
const { aiChat, aiChatHistory } = vi.hoisted(() => ({ aiChat:vi.fn(),aiChatHistory:vi.fn() }));
vi.mock('../api', () => ({ api:{aiChat,aiChatHistory} }));
import AiConversation from './AiConversation.vue';
let cleanup: (() => void) | undefined;
const flush = async () => { await new Promise(resolve=>setTimeout(resolve,0)); await nextTick(); };
beforeEach(() => { aiChat.mockReset(); aiChatHistory.mockReset(); });
afterEach(() => { cleanup?.(); cleanup=undefined; });
function mount(chatId=ref<number|null>(null)) {
  const root=document.createElement('div');document.body.append(root);
  const app=createApp({setup:()=>()=>h(AiConversation,{chatId:chatId.value,'onUpdate:chatId':id=>{chatId.value=id;}})});
  app.mount(root);cleanup=()=>{app.unmount();root.remove();};return root;
}
async function submit(root: HTMLElement, text: string) {
  const input=root.querySelector('textarea')!;input.value=text;input.dispatchEvent(new Event('input',{bubbles:true}));
  await nextTick();root.querySelector('form')!.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));await flush();
}
it('keeps a quick follow-up visible when the new conversation receives its ID',async()=>{
  aiChat.mockResolvedValueOnce({chatId:42,text:'Первый ответ'}).mockResolvedValueOnce({chatId:42,text:'Второй ответ'});
  const root=mount();await flush();
  await submit(root,'Первый вопрос');
  expect(aiChatHistory).not.toHaveBeenCalled();
  await submit(root,'Второй вопрос');
  expect(aiChat.mock.calls[1]).toEqual(['Второй вопрос',{chatId:42}]);
  expect(root.textContent).toContain('Первый ответ');
  expect(root.textContent).toContain('Второй вопрос');
  expect(root.textContent).toContain('Второй ответ');
});
it('waits for a selected conversation to load before allowing a new question',async()=>{
  let finish!: (v: unknown)=>void;
  aiChatHistory.mockReturnValue(new Promise(resolve=>{finish=resolve;}));
  const root=mount(ref<number|null>(42));await nextTick();
  expect(root.querySelector('textarea')!.disabled).toBe(true);
  await submit(root,'Слишком рано');
  expect(aiChat).not.toHaveBeenCalled();
  finish({messages:[]});await flush();
  expect(root.querySelector('textarea')!.disabled).toBe(false);
});

it('не переносит черновик в соседний разговор, даже когда его история запаздывает', async () => {
  const id = ref<number | null>(10);
  aiChatHistory.mockResolvedValue({ messages: [] });
  const root = mount(id); await flush();
  const field = root.querySelector('textarea')!;
  field.value = 'Вопрос по договору А';
  field.dispatchEvent(new Event('input', { bubbles: true }));
  let finish!: (value: unknown) => void;
  aiChatHistory.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  id.value = 20; await flush();
  expect(field.value).toBe('');
  id.value = 10; await flush();
  finish({ messages: [{ role: 'user', content: 'История Б' }] }); await flush();
  expect(field.value).toBe('Вопрос по договору А');
  expect(root.textContent).not.toContain('История Б');
  id.value = null; await flush();
  expect(field.value).toBe('');
  expect(aiChat).not.toHaveBeenCalled();
});

it('рендерит кликабельные чипы источников БЗ и вызывает open-wiki с id и space (#308)', async () => {
  const openedWiki: Array<[number, 'wiki' | 'helpdesk']> = [];
  aiChat.mockResolvedValueOnce({
    chatId: 55,
    text: 'По статье «Регламент» заявление подаётся заранее.',
    references: [
      { id: 42, title: 'Регламент отпусков', objectTypeKey: 'wiki', statusName: 'Компания', kind: 'wiki', space: 'wiki' },
      { id: 88, title: 'Настройка ЭЦП', objectTypeKey: 'wiki', statusName: 'Поддержка', kind: 'wiki', space: 'helpdesk' },
    ],
  });
  const root = document.createElement('div');
  document.body.append(root);
  const chatId = ref<number | null>(null);
  const app = createApp({
    setup: () => () => h(AiConversation, {
      chatId: chatId.value,
      'onUpdate:chatId': (id: number) => { chatId.value = id; },
      'onOpen-wiki': (id: number, space: 'wiki' | 'helpdesk') => { openedWiki.push([id, space]); },
    }),
  });
  app.mount(root);
  cleanup = () => { app.unmount(); root.remove(); };
  await flush();

  await submit(root, 'Какой регламент?');
  const wikiChip = root.querySelector<HTMLButtonElement>('[data-test="ai-wiki-ref-42"]')!;
  const helpdeskChip = root.querySelector<HTMLButtonElement>('[data-test="ai-wiki-ref-88"]')!;
  expect(wikiChip.textContent).toContain('Регламент отпусков');
  expect(wikiChip.textContent).toContain('Компания');
  expect(helpdeskChip.textContent).toContain('Поддержка');

  wikiChip.click();
  helpdeskChip.click();
  expect(openedWiki).toEqual([[42, 'wiki'], [88, 'helpdesk']]);
});
