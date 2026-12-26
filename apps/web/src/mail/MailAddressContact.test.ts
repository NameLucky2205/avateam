// @vitest-environment happy-dom
import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
import { createApp,defineComponent,h,nextTick,type App } from 'vue';
import MailAddressContact from './MailAddressContact.vue';

const { lookup,save }=vi.hoisted(() => ({ lookup:vi.fn(),save:vi.fn() }));
vi.mock('../api',() => ({ api:{mail:{contactsByAddress:lookup,contactFromAddress:save}} }));
vi.mock('../auth',async () => ({ token:(await import('vue')).ref('test-session') }));
let app:App,host:HTMLDivElement;
let openContact:ReturnType<typeof vi.fn<(id: number) => void>>,saved:ReturnType<typeof vi.fn<() => void>>;
const flush=async () => { await nextTick();await new Promise(resolve => setTimeout(resolve,0));await nextTick(); };
function mount():void {
  openContact=vi.fn<(id: number) => void>();saved=vi.fn<() => void>();
  app=createApp(defineComponent({setup:() => () => h(MailAddressContact,{
    address:{email:'Person@Example.test',name:'Имя из письма'},onOpenContact:openContact,onSaved:saved,
  })}));
  host=document.createElement('div');document.body.append(host);app.mount(host);
}
async function show():Promise<void> {
  host.querySelector('button')!.focus();
  host.querySelector('button')!.click();await flush();
  expect(host.querySelector('button')!.getAttribute('aria-expanded')).toBe('true');
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull());
  await flush();
}
const button=(text:string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes(text));

beforeEach(() => {
  lookup.mockReset().mockResolvedValue({contacts:[],canCreate:true});
  save.mockReset().mockResolvedValue({contacts:[{id:8,name:'Исправленное имя'}],created:true});
});
afterEach(() => { app?.unmount();document.body.replaceChildren(); });

describe('адрес письма → контакт',() => {
  it('предлагает имя из письма, сохраняет исправленное и узнаёт контакт сразу',async () => {
    mount();await flush();await show();
    const input=document.querySelector<HTMLInputElement>('input')!;
    expect(input.value).toBe('Имя из письма');
    input.value='Исправленное имя';input.dispatchEvent(new Event('input',{bubbles:true}));await flush();
    document.querySelector('form')!.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));await flush();
    expect(save).toHaveBeenCalledWith({email:'person@example.test',name:'Исправленное имя'});
    expect(host.textContent).toContain('Исправленное имя');
    expect(saved).toHaveBeenCalledTimes(1);
    button('открыть контакт')!.click();await flush();
    expect(openContact).toHaveBeenCalledWith(8);
  });
  it('существующий контакт показывает записанным именем и не предлагает дубль',async () => {
    lookup.mockResolvedValue({contacts:[{id:7,name:'Имя в справочнике'}],canCreate:true});
    mount();await flush();expect(host.textContent).toContain('Имя в справочнике');
    await show();expect(button('Добавить в контакты')).toBeUndefined();
    button('открыть контакт')!.click();await flush();expect(openContact).toHaveBeenCalledWith(7);
    expect(save).not.toHaveBeenCalled();
  });
  it('ошибка проверки не превращается в отсутствие контакта и создание дубля',async () => {
    lookup.mockRejectedValue(new Error('Временно недоступно'));
    mount();await flush();await show();
    expect(document.querySelector('[role=alert]')?.textContent).toContain('Временно недоступно');
    expect(button('Добавить в контакты')).toBeUndefined();expect(save).not.toHaveBeenCalled();
    lookup.mockResolvedValue({contacts:[],canCreate:false});button('Повторить')!.click();await flush();
    expect(document.body.textContent).toContain('нет права добавлять контакты');
  });
  it('двойное отправление формы не создаёт второй запрос',async () => {
    let finish!:(value:unknown) => void;
    save.mockImplementation(() => new Promise(resolve => { finish=resolve; }));
    mount();await flush();await show();
    const form=document.querySelector('form')!;
    form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
    form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
    expect(save).toHaveBeenCalledTimes(1);
    finish({contacts:[{id:8,name:'Контакт'}],created:true});await flush();
  });
});
