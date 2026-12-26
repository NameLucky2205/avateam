// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick } from 'vue';

// Подключение ящика администратором (31.10.2026): сотрудник, адрес, пароль;
// сервер подставляется по домену, для незнакомого домена — поля сервера.
vi.mock('./mailbox-mirrors', () => ({ mirrorApi: { connectHint: vi.fn(), connect: vi.fn() } }));
vi.mock('../api', () => ({ api: { users: vi.fn() } }));
import Form from './MailboxConnectForm.vue';
import { mirrorApi } from './mailbox-mirrors';
import { api } from '../api';

const PEOPLE = [
  { id: 108, login: 'xxx', name: 'Виктор Смирнов', role: 'admin', kind: 'staff', status: 'active', type: 'user' },
  { id: 158, login: 'claude-dev', name: 'Клод', role: 'member', kind: 'agent', status: 'active', type: 'user' },
];
let cleanup: (() => void) | undefined;
const events: { connected: unknown[] } = { connected: [] };

async function settle(): Promise<void> { for (let i = 0; i < 6; i++) { await Promise.resolve(); await nextTick(); } }
function mount(): HTMLElement {
  const root = document.createElement('div'); document.body.append(root);
  const app = createApp(Form, { onConnected: (r: unknown) => events.connected.push(r) });
  app.mount(root); cleanup = () => { app.unmount(); root.remove(); };
  return root;
}
function set(el: HTMLInputElement, value: string): void {
  el.value = value; el.dispatchEvent(new Event('input'));
}
async function openOwnerSelect(root: HTMLElement): Promise<HTMLElement[]> {
  const trigger = root.querySelector<HTMLButtonElement>('[aria-label="Чей ящик"]')!;
  trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await settle();
  return [...document.body.querySelectorAll<HTMLElement>('[role="option"]')];
}
async function pickOwner(root: HTMLElement, label: string): Promise<void> {
  const options = await openOwnerSelect(root);
  const opt = options.find((o) => o.textContent?.includes(label))!;
  opt.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }));
  opt.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
  await settle();
}
async function fill(root: HTMLElement, email: string): Promise<void> {
  await pickOwner(root, 'Виктор Смирнов');
  const mail = root.querySelector<HTMLInputElement>('input[type="email"]')!;
  set(mail, email); mail.dispatchEvent(new Event('blur'));
  set(root.querySelector<HTMLInputElement>('input[type="password"]')!, 'secret');
  await settle();
}
const submitButton = (root: HTMLElement) =>
  [...root.querySelectorAll('button')].find((b) => b.textContent?.includes('Подключить и смотреть'))!;

beforeEach(() => {
  vi.clearAllMocks(); events.connected = [];
  vi.mocked(api.users).mockResolvedValue(PEOPLE as never);
  vi.mocked(mirrorApi.connect).mockResolvedValue({ mirrorId: 5, sourceId: 30, created: true });
});
afterEach(() => { cleanup?.(); cleanup = undefined; });

describe('Подключение ящика сотрудника', () => {
  it('в списке «Чей ящик» — люди, без агентов', async () => {
    const root = mount(); await settle();
    const options = (await openOwnerSelect(root)).map((o) => o.textContent?.trim());
    expect(options).toContain('Виктор Смирнов');
    expect(options).not.toContain('Клод');
  });

  it('домен знакомый: сервер подставлен, уходит без сервера — его возьмёт API', async () => {
    vi.mocked(mirrorApi.connectHint).mockResolvedValue({ imapHost: 'imap.example.com', imapPort: 993, useSsl: true });
    const root = mount(); await settle();
    await fill(root, 'xxx@example.com');
    expect(root.textContent).toContain('imap.example.com:993');
    submitButton(root).click(); await settle();
    expect(mirrorApi.connect).toHaveBeenCalledWith({ ownerId: 108, email: 'xxx@example.com', password: 'secret' });
    expect(events.connected).toEqual([{ mirrorId: 5, sourceId: 30, created: true }]);
  });

  it('домен незнакомый: просит сервер и отправляет его', async () => {
    vi.mocked(mirrorApi.connectHint).mockResolvedValue(null);
    const root = mount(); await settle();
    await fill(root, 'boss@new.example');
    expect(root.textContent).toContain('укажите IMAP-сервер');
    expect(submitButton(root).disabled).toBe(true);
    set(root.querySelector<HTMLInputElement>('input[placeholder="imap.example.ru"]')!, 'imap.new.example');
    await settle();
    submitButton(root).click(); await settle();
    expect(mirrorApi.connect).toHaveBeenCalledWith(expect.objectContaining({
      email: 'boss@new.example', imapHost: 'imap.new.example', imapPort: 993, useSsl: true,
    }));
  });

  it('ошибку сервера (неверный пароль) показывает, окно не закрывает', async () => {
    vi.mocked(mirrorApi.connectHint).mockResolvedValue({ imapHost: 'imap.example.com', imapPort: 993, useSsl: true });
    vi.mocked(mirrorApi.connect).mockRejectedValue(new Error('IMAP: Authentication failed'));
    const root = mount(); await settle();
    await fill(root, 'xxx@example.com');
    submitButton(root).click(); await settle();
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('Authentication failed');
    expect(events.connected).toEqual([]);
  });
});
