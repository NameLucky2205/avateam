// @vitest-environment happy-dom
import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
import { createApp,nextTick,type App } from 'vue';
import McpAccessConstructor from './McpAccessConstructor.vue';
import McpActionHistory from './McpActionHistory.vue';
import { currentUser } from '../auth';

const { request, confirm }=vi.hoisted(() => ({request:vi.fn(),confirm:vi.fn()}));
vi.mock('@/lib/action-help', () => ({confirmAction:confirm}));
vi.mock('../http',() => ({req:request}));
vi.mock('../auth',async () => ({currentUser:(await import('vue')).ref({id:7,role:'admin'})}));
vi.mock('@/components/ui/sonner',() => ({toast:{success:vi.fn(),error:vi.fn()}}));
let app:App,host:HTMLDivElement;
const oldKey={id:1,name:'Существующий ключ',createdAt:'2026-10-01T12:00:00Z',lastUsedAt:null,expiresAt:'2027-01-01T12:00:00Z',expiryState:'active',roleLimit:null,allowedTools:null};
const catalog=[{name:'get_record',description:'Прочитать запись',readOnly:true},{name:'create_record',description:'Создать запись',readOnly:false}];
let rows:Record<string,unknown>[];
const flush=async () => {await nextTick();await new Promise(resolve => setTimeout(resolve,0));await nextTick();};
const createButton=() => [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('Создать ключ'))!;
async function mount(rulesOnly = false):Promise<void> {
  host=document.createElement('div');document.body.append(host);app=createApp(McpAccessConstructor,{rulesOnly});app.mount(host);await flush();
}
async function setName():Promise<void> {
  const name=host.querySelector<HTMLInputElement>('input[placeholder^="Название ключа"]')!;
  name.value='Новый ключ';name.dispatchEvent(new Event('input',{bubbles:true}));await flush();
}
beforeEach(() => {
  currentUser.value={id:7,role:'admin'} as typeof currentUser.value;
  rows=[{...oldKey}];
  confirm.mockReset().mockResolvedValue(true);
  request.mockReset().mockImplementation(async (url:string,options?:{method?:string;body?:string}) => {
    if (url.startsWith('/api/mcp/action-log?')) return {items:[]};
    if (url==='/api/mcp/skills') return [];
    if (url==='/api/mcp/key-tools') return catalog;
    if (url==='/api/mcp/keys' && options?.method==='POST') {
      const body=JSON.parse(options.body!);
      const row={...oldKey,...body,id:2,token:'synthetic-test-token'};rows.push(row);return row;
    }
    if (url==='/api/mcp/keys') return rows;
    if (url.includes('rules')) return {enabled:false,text:'',updatedAt:null};
    throw new Error('Unexpected request '+url);
  });
});
afterEach(() => {app?.unmount();document.body.replaceChildren();});

const findButton = (text:string) => [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === text);

describe('личный кабинет MCP', () => {
  it('показывает сотруднику инструкцию, только личный журнал и токен до подтверждения', async () => {
    currentUser.value = {id:7,role:'member'} as typeof currentUser.value;
    await mount(); await setName();
    expect(request.mock.calls.some(([url]) => url.includes('agent-rules'))).toBe(false);
    expect(request.mock.calls.some(([url]) => url.includes('action-log?') && url.includes('mine=true'))).toBe(true);
    for (const hint of ['Codex','Claude Code','Cursor','ChatGPT','OAuth','TEAMERP_MCP_TOKEN']) {
      expect(host.textContent).toContain(hint);
    }
    createButton().click(); await flush();
    expect(host.querySelector<HTMLInputElement>('input[type=password]')?.value).toBe('synthetic-test-token');
    expect(host.textContent).not.toContain('synthetic-test-token');
    findButton('Показать токен')!.click(); await flush();
    expect(host.querySelector('[aria-label="Одноразовый показ токена"]')?.getAttribute('type')).toBe('text');
    findButton('Скрыть токен')!.click(); await flush();
    await setName();
    expect(createButton().disabled).toBe(true);
    findButton('Я сохранил токен')!.click(); await flush();
    expect(host.querySelector('input[type=password]')).toBeNull();
    expect(createButton().disabled).toBe(false);
  });

  it('фильтрует личный журнал по ключу без переключения на общий журнал', async () => {
    await mount();
    const filter = host.querySelector<HTMLButtonElement>('[aria-label="Ключ в журнале"]')!;
    const enter = () => new KeyboardEvent('keydown',{key:'Enter',code:'Enter',bubbles:true,cancelable:true});
    filter.focus(); filter.dispatchEvent(enter()); await flush();
    const key = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(o => o.textContent?.includes('Ключ №1'))!;
    key.focus(); key.dispatchEvent(enter()); await flush();
    const last = new URL(request.mock.calls.at(-1)![0], 'https://example.test');
    expect(last.searchParams.get('mine')).toBe('true');
    expect(last.searchParams.get('apiKeyId')).toBe('1');
  });

  it('при запрете оставляет отзыв и историю доступными, после разрешения повторно загружает инструменты', async () => {
    let enabled = false;
    request.mockImplementation(async (url:string) => {
      if (url === '/api/mcp/key-tools') return enabled ? catalog : [];
      if (url === '/api/mcp/keys') return rows;
      if (url === '/api/mcp/keys/1') return {ok:true};
      return {items:[]};
    });
    await mount();
    expect(host.textContent).toContain('Доступ к MCP ограничен');
    expect(host.textContent).toContain('Действия моих агентов');
    for (const label of ['Создать ключ','Инструменты','Продлить']) expect(findButton(label)).toBeUndefined();
    confirm.mockResolvedValueOnce(false);
    findButton('Отозвать')!.click(); await flush();
    expect(request.mock.calls.some(([,opts]) => opts?.method === 'DELETE')).toBe(false);
    findButton('Отозвать')!.click(); await flush();
    expect(request).toHaveBeenCalledWith('/api/mcp/keys/1',{method:'DELETE'});
    expect(host.textContent).not.toContain(oldKey.name);
    enabled = true;
    findButton('Проверить доступ')!.click(); await flush();
    expect(createButton()).toBeDefined();
  });

  it('продлевает свой ключ без замены токена', async () => {
    await mount();
    findButton('Продлить')!.click(); await flush();
    request.mockResolvedValueOnce({...oldKey,expiresAt:'2028-04-04T12:00:00Z'});
    findButton('Продлить')!.click(); await flush();
    expect(request).toHaveBeenCalledWith('/api/mcp/keys/1/extend',{method:'POST',body:'{"ttlDays":90}'});
    expect(host.textContent).toContain('04.04.2028');
    expect(host.querySelector('input[type=password]')).toBeNull();
  });

  it('переключает адрес MCP между обычным режимом и Code Mode, обновляет JSON-сниппет и показывает панель навыков', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    await mount();

    const urlInput = host.querySelector<HTMLInputElement>('[aria-label="Адрес MCP-сервера"]')!;
    expect(urlInput.value).toBe(`${window.location.origin}/api/mcp`);
    expect(host.textContent).toContain('Навыки Code Mode');
    expect(host.textContent).toContain('"mcpServers"');

    const codeBtn = findButton('Code Mode (−97% токенов)')!;
    expect(codeBtn).toBeDefined();
    codeBtn.click();
    await flush();

    expect(urlInput.value).toBe(`${window.location.origin}/api/mcp?mode=code`);
    expect(codeBtn.getAttribute('aria-checked')).toBe('true');
    expect(host.textContent).toContain(`${window.location.origin}/api/mcp?mode=code`);

    const copyJsonBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.includes('Копировать JSON'),
    )!;
    copyJsonBtn.click();
    await flush();
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining('/api/mcp?mode=code'));

    findButton('Обычный MCP')!.click();
    await flush();
    expect(urlInput.value).toBe(`${window.location.origin}/api/mcp`);
  });

  it('режим общих правил администратора не загружает личные ключи и события', async () => {
    await mount(true);
    expect(request.mock.calls).toEqual([['/api/mcp/agent-rules']]);
    expect(host.textContent).toContain('Правила оформления для агентов');
    expect(host.textContent).not.toContain('Личные API-ключи');
    expect(host.textContent).not.toContain('Навыки Code Mode');
  });

  it('участнику не выдаёт редактор общих правил даже при прямом открытии компонента', async () => {
    currentUser.value = {id:7,role:'member'} as typeof currentUser.value;
    await mount(true);
    expect(request).not.toHaveBeenCalled();
    expect(host.querySelector('textarea')).toBeNull();
  });

  it('в общем журнале загружает следующую страницу и не раскрывает аргументы или секреты', async () => {
    const records = Array.from({length:21},(_,i) => ({
      id:50-i,toolName:'get_record',userName:'Автор',apiKeyId:12,createdAt:'2026-10-01T10:01:02Z',status:'ok',
      summary:'Authorization: Bearer synthetic-test-token',apiKeyName:'synthetic-test-token',
    }));
    request.mockResolvedValueOnce({items:records}).mockResolvedValueOnce({items:[{...records[20],toolName:'update_record'}]});
    host = document.createElement('div'); document.body.append(host);
    app = createApp(McpActionHistory, {admin:true, userId:7}); app.mount(host); await flush();
    const first = new URL(request.mock.calls[0]![0], 'https://example.test');
    expect(first.searchParams.has('mine')).toBe(false);
    expect(first.searchParams.get('userId')).toBe('7');
    expect(host.textContent).toContain('Автор');
    expect(host.textContent).not.toContain('synthetic-test-token');
    expect(host.querySelectorAll('li')).toHaveLength(20);
    findButton('Показать ещё')!.click(); await flush();
    expect(request.mock.calls[1]![0]).toContain('beforeId=31');
    expect(host.textContent).toContain('update_record');
    expect(findButton('Показать ещё')).toBeUndefined();
  });
});

describe('выдача MCP-ключа',() => {
  it('по умолчанию ограничивает новый ключ чтением и ролью участника; старый не меняется',async () => {
    await mount();await setName();
    expect(host.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="Роль нового ключа"]')?.textContent?.trim()).toBe('Участник');
    expect(host.querySelector('[aria-label="get_record"]')?.getAttribute('aria-checked')).toBe('true');
    expect(host.querySelector('[aria-label="create_record"]')?.getAttribute('aria-checked')).toBe('false');
    expect(host.textContent).toContain('По правам владельца');expect(host.textContent).toContain('Все инструменты');
    createButton().click();await flush();
    const posted=request.mock.calls.find(([url,options]) => url==='/api/mcp/keys' && options?.method==='POST');
    expect(JSON.parse(posted![1].body)).toMatchObject({name:'Новый ключ',roleLimit:'member',allowedTools:['get_record']});
    expect(rows[0]).toEqual(oldKey);
  });
  it('отправляет выбранные роль и инструменты явно',async () => {
    await mount();await setName();
    const role=host.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="Роль нового ключа"]')!;
    role.focus();role.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',code:'Enter',bubbles:true,cancelable:true}));await flush();
    const adminOption=[...document.querySelectorAll<HTMLElement>('[role="option"]')].find(el => el.textContent?.includes('Администратор'))!;
    adminOption.focus();adminOption.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',code:'Enter',bubbles:true,cancelable:true}));await flush();
    host.querySelector('summary')!.click();await flush();
    host.querySelector<HTMLButtonElement>('[aria-label="create_record"]')!.click();await flush();
    createButton().click();await flush();
    const posted=request.mock.calls.find(([url,options]) => url==='/api/mcp/keys' && options?.method==='POST');
    expect(JSON.parse(posted![1].body)).toMatchObject({roleLimit:'admin',allowedTools:['get_record','create_record']});
  });
  it('участник не может выбрать административную роль',async () => {
    currentUser.value={id:7,role:'member'} as typeof currentUser.value;
    await mount();
    const role=host.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="Роль нового ключа"]')!;
    role.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}));await flush();
    const options=[...document.querySelectorAll<HTMLElement>('[role="option"]')].map(el => el.textContent?.trim());
    expect(options).toEqual(['Участник']);
  });
  it('не создаёт ключ при недоступном каталоге инструментов',async () => {
    request.mockImplementation(async (url:string) => {
      if (url==='/api/mcp/key-tools') throw new Error('Каталог недоступен');
      return url==='/api/mcp/keys' ? rows : {enabled:false,text:'',updatedAt:null};
    });
    await mount();await setName();expect(createButton().disabled).toBe(true);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Каталог недоступен');
  });
  it('группирует инструменты, почту по умолчанию не выбирает, группу можно выбрать целиком',async () => {
    request.mockImplementation(async (url:string,options?:{method?:string;body?:string}) => {
      if (url==='/api/mcp/key-tools') return [
        {name:'get_record',description:'Прочитать',readOnly:true,group:'records',groupName:'Записи',byDefault:true},
        {name:'mail_list_messages',description:'Письма',readOnly:true,group:'mail',groupName:'Почта',byDefault:false},
        {name:'mail_update_messages',description:'Разбор',readOnly:false,group:'mail',groupName:'Почта',byDefault:false},
      ];
      if (url==='/api/mcp/keys' && options?.method==='POST') return {...oldKey,...JSON.parse(options.body!),id:3,token:'synthetic-test-token'};
      return url==='/api/mcp/keys' ? rows : {enabled:false,text:'',updatedAt:null};
    });
    await mount();await setName();
    host.querySelector('summary')!.click();await flush();
    expect([...host.querySelectorAll('legend')].map(l => l.textContent?.trim().split(' · ')[0])).toEqual(['Записи','Почта']);
    expect(host.querySelector('[aria-label="mail_list_messages"]')?.getAttribute('aria-checked')).toBe('false');
    expect(host.textContent).toContain('изменяет');
    const pick=[...host.querySelectorAll<HTMLButtonElement>('legend button')][1]!;
    expect(pick.textContent).toContain('Выбрать группу');pick.click();await flush();
    createButton().click();await flush();
    const posted=request.mock.calls.find(([url,options]) => url==='/api/mcp/keys' && options?.method==='POST');
    expect(JSON.parse(posted![1].body).allowedTools).toEqual(['get_record','mail_list_messages','mail_update_messages']);
  });
});

describe('инструменты выданного MCP-ключа',() => {
  const toolCatalog=[
    {name:'get_record',description:'Прочитать',readOnly:true,group:'records',groupName:'Записи',byDefault:true},
    {name:'create_record',description:'Создать',readOnly:false,group:'records',groupName:'Записи',byDefault:false},
    {name:'mail_list_messages',description:'Письма',readOnly:true,group:'mail',groupName:'Почта',byDefault:false},
  ];
  const button=(root:ParentNode,text:string) => [...root.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim().endsWith(text))!;
  const editor=() => host.querySelector<HTMLElement>('[data-key-tools="1"]')!;
  beforeEach(() => {
    request.mockImplementation(async (url:string,options?:{method?:string;body?:string}) => {
      if (url==='/api/mcp/key-tools') return toolCatalog;
      if (url==='/api/mcp/keys/1' && options?.method==='PATCH') return {...oldKey,...JSON.parse(options.body!)};
      return url==='/api/mcp/keys' ? rows : {enabled:false,text:'',updatedAt:null};
    });
  });
  it('сохраняет только разрешённую часть ключа после обновления политики', async () => {
    rows=[{...oldKey,allowedTools:['get_record','remove_from_board']}];
    await mount();
    expect(host.textContent).toContain('Доступно инструментов: 1 из 2');
    button(host,'Инструменты').click();await flush();
    expect(editor().textContent).toContain('заблокированные администратором');
    button(editor(),'Сохранить').click(); await flush();
    expect(request).toHaveBeenCalledWith('/api/mcp/keys/1',{method:'PATCH',body:'{"allowedTools":["get_record"]}'});
  });
  it('старый ключ: предзаполняет всё, кроме почты, сохраняет явный список PATCH-запросом',async () => {
    await mount();
    button(host,'Инструменты').click();await flush();
    expect(editor().getAttribute('aria-label')).toBe('Инструменты ключа «Существующий ключ»');
    const box=(name:string) => editor().querySelector<HTMLButtonElement>(`[aria-label="${name}"]`)!;
    expect(box('get_record').getAttribute('aria-checked')).toBe('true');
    expect(box('create_record').getAttribute('aria-checked')).toBe('true');
    expect(box('mail_list_messages').getAttribute('aria-checked')).toBe('false');
    const save=button(editor(),'Сохранить');
    expect(save.disabled).toBe(true);
    box('create_record').click();await flush();
    const mailGroup=[...editor().querySelectorAll<HTMLButtonElement>('legend button')][1]!;
    expect(mailGroup.textContent).toContain('Выбрать группу');mailGroup.click();await flush();
    expect(save.disabled).toBe(false);
    save.click();await flush();
    const patched=request.mock.calls.find(([url,options]) => url==='/api/mcp/keys/1' && options?.method==='PATCH');
    expect(JSON.parse(patched![1].body)).toEqual({allowedTools:['get_record','mail_list_messages']});
    expect(host.querySelector('[data-key-tools="1"]')).toBeNull();
    expect(host.textContent).toContain('Инструментов: 2');
  });
  it('пустой список сохранить нельзя, «Отмена» закрывает без запроса',async () => {
    rows=[{...oldKey,allowedTools:['get_record']}];
    await mount();
    button(host,'Инструменты').click();await flush();
    editor().querySelector<HTMLButtonElement>('[aria-label="get_record"]')!.click();await flush();
    expect(button(editor(),'Сохранить').disabled).toBe(true);
    button(editor(),'Отмена').click();await flush();
    expect(host.querySelector('[data-key-tools="1"]')).toBeNull();
    expect(request.mock.calls.some(([,options]) => options?.method==='PATCH')).toBe(false);
  });
});
