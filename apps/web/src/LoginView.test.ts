// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import LoginView from './LoginView.vue';

const { loginMock } = vi.hoisted(() => ({
  loginMock: vi.fn(),
}));

vi.mock('./auth', () => ({
  login: loginMock,
  submitSignupRequest: vi.fn(),
}));

vi.mock('./RegisterForm.vue', () => ({
  default: { template: '<div data-test="register-stub" />' },
}));

vi.mock('@/components/brand/AppLogo.vue', () => ({
  default: { template: '<div />' },
}));

vi.mock('@/components/ui/tabs', async () => {
  const { defineComponent, h: render } = await import('vue');
  const pass = defineComponent({ setup: (_, { slots }) => () => render('div', slots.default?.()) });
  return {
    Tabs: pass,
    TabsList: pass,
    TabsTrigger: defineComponent({
      props: { value: String },
      setup: (p, { slots }) => () => render('button', { type: 'button', 'data-tab': p.value }, slots.default?.()),
    }),
    TabsContent: defineComponent({
      props: { value: String },
      setup: (p, { slots }) => () => (p.value === 'login' ? render('div', slots.default?.()) : null),
    }),
  };
});

let app: App | undefined;
let host: HTMLDivElement | undefined;

const flush = async () => {
  await new Promise((done) => setTimeout(done, 0));
  await nextTick();
};

function mountLogin() {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({ setup: () => () => h(LoginView) });
  app.mount(host);
}

function setInput(el: HTMLInputElement, value: string): void {
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

beforeEach(() => {
  vi.clearAllMocks();
  loginMock.mockResolvedValue(true);
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  host?.remove();
  host = undefined;
});

describe('LoginView: оформление V5-B и совместимость с Chrome SecurityAgent (без нативного form.submit)', () => {
  it('открывается на форме входа с рабочими полями #login и #password и заголовком H1', async () => {
    mountLogin();
    await flush();
    expect(host!.querySelector('h1')?.textContent?.trim()).toBe('Рабочее пространство команды');
    expect(host!.querySelector('#login')).not.toBeNull();
    expect(host!.querySelector('#password')).not.toBeNull();
    expect(host!.textContent).toContain('Доступ только для сотрудников аккаунта');
  });

  it('кнопка «Войти» имеет type="button" и вызывает login() по клику без нативного submit', async () => {
    mountLogin();
    await flush();

    const form = host!.querySelector<HTMLFormElement>('form')!;
    const nativeSubmitSpy = vi.fn();
    form.addEventListener('submit', nativeSubmitSpy);

    const loginInput = host!.querySelector<HTMLInputElement>('#login')!;
    const passwordInput = host!.querySelector<HTMLInputElement>('#password')!;
    const submitBtn = [...host!.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes('Войти'))!;

    expect(submitBtn.type).toBe('button');

    setInput(loginInput, 'admin');
    setInput(passwordInput, 'secret123');
    await nextTick();

    submitBtn.click();
    await flush();

    expect(nativeSubmitSpy).not.toHaveBeenCalled();
    expect(loginMock).toHaveBeenCalledOnce();
    expect(loginMock).toHaveBeenCalledWith('admin', 'secret123', '');
  });

  it('Enter на кнопке видимости не запускает вход и сохраняет нативное нажатие кнопки', async () => {
    mountLogin();
    await flush();
    setInput(host!.querySelector<HTMLInputElement>('#login')!, 'qa-user');
    const input = host!.querySelector<HTMLInputElement>('#password')!;
    setInput(input, 'test-only-password');
    await nextTick();
    const toggle = host!.querySelector<HTMLButtonElement>('[aria-label="Показать пароль"]')!;
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    toggle.dispatchEvent(enter);
    await flush();
    expect(enter.defaultPrevented).toBe(false);
    expect(loginMock).not.toHaveBeenCalled();
  });

  it('Enter в поле логина и в поле пароля вызывает login() и отменяет нативный submit', async () => {
    mountLogin();
    await flush();

    const loginInput = host!.querySelector<HTMLInputElement>('#login')!;
    const passwordInput = host!.querySelector<HTMLInputElement>('#password')!;

    setInput(loginInput, 'qa-user');
    setInput(passwordInput, 'pass123');
    await nextTick();

    const enterOnLogin = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    loginInput.dispatchEvent(enterOnLogin);
    await flush();

    expect(enterOnLogin.defaultPrevented).toBe(true);
    expect(loginMock).toHaveBeenCalledTimes(1);
    expect(loginMock).toHaveBeenCalledWith('qa-user', 'pass123', '');

    setInput(passwordInput, 'pass456');
    await nextTick();

    const enterOnPassword = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    passwordInput.dispatchEvent(enterOnPassword);
    await flush();

    expect(enterOnPassword.defaultPrevented).toBe(true);
    expect(loginMock).toHaveBeenCalledTimes(2);
    expect(loginMock).toHaveBeenLastCalledWith('qa-user', 'pass456', '');
  });

  it('во время загрузки кнопка отключена, повторные клики и Enter игнорируются', async () => {
    let resolveLogin!: (ok: boolean) => void;
    loginMock.mockImplementationOnce(() => new Promise<boolean>((r) => { resolveLogin = r; }));

    mountLogin();
    await flush();

    const loginInput = host!.querySelector<HTMLInputElement>('#login')!;
    const passwordInput = host!.querySelector<HTMLInputElement>('#password')!;
    const submitBtn = [...host!.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes('Войти'))!;

    setInput(loginInput, 'admin');
    setInput(passwordInput, 'secret');
    await nextTick();

    submitBtn.click();
    await nextTick();

    expect(submitBtn.disabled).toBe(true);
    submitBtn.click();
    passwordInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await flush();

    expect(loginMock).toHaveBeenCalledTimes(1);

    resolveLogin(true);
    await flush();
    expect(submitBtn.disabled).toBe(false);
  });

  it('поддерживает 2FA-шаг: Enter в поле кода отправляет код', async () => {
    loginMock.mockResolvedValueOnce(false).mockResolvedValueOnce(true);

    mountLogin();
    await flush();

    const loginInput = host!.querySelector<HTMLInputElement>('#login')!;
    const passwordInput = host!.querySelector<HTMLInputElement>('#password')!;
    const submitBtn = [...host!.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes('Войти'))!;

    setInput(loginInput, 'admin');
    setInput(passwordInput, 'secret');
    await nextTick();

    submitBtn.click();
    await flush();

    const codeInput = host!.querySelector<HTMLInputElement>('#two-factor-code')!;
    expect(codeInput).not.toBeNull();
    setInput(codeInput, '123456');
    await nextTick();

    const enterOnCode = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    codeInput.dispatchEvent(enterOnCode);
    await flush();

    expect(enterOnCode.defaultPrevented).toBe(true);
    expect(loginMock).toHaveBeenLastCalledWith('admin', 'secret', '123456');
  });
});
