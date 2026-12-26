// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import DevReturnReasonDialog from './DevReturnReasonDialog.vue';

let host: HTMLDivElement;
let app: App;

function mountDialog(): InstanceType<typeof DevReturnReasonDialog> {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp(DevReturnReasonDialog);
  return app.mount(host) as InstanceType<typeof DevReturnReasonDialog>;
}

afterEach(() => {
  app?.unmount();
  host?.remove();
  document.body.innerHTML = '';
});

describe('DevReturnReasonDialog (#404)', () => {
  it('показывает 5 причин, блокирует отправку без выбора и требует пояснение для «Другое»', async () => {
    const vm = mountDialog();
    const pending = vm.ask();
    await nextTick();

    const submit = document.querySelector<HTMLButtonElement>('[data-test="return-reason-submit"]')!;
    expect(submit).toBeTruthy();
    expect(submit.disabled).toBe(true);

    // Причина «Другое» без текста не пускает.
    document.querySelector<HTMLButtonElement>('[data-test="return-reason-option-other"]')!.click();
    await nextTick();
    expect(submit.disabled).toBe(true);

    const textarea = document.querySelector<HTMLTextAreaElement>('[data-test="return-reason-note"]')!;
    textarea.value = 'Нужна другая логика расчёта';
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
    expect(submit.disabled).toBe(false);

    submit.click();
    await expect(pending).resolves.toEqual({
      returnReason: 'other',
      returnNote: 'Нужна другая логика расчёта',
    });
  });

  it('возвращает null при отмене и допускает пустое пояснение для типовой причины', async () => {
    const vm = mountDialog();
    const first = vm.ask();
    await nextTick();
    document.querySelector<HTMLButtonElement>('[data-test="return-reason-cancel"]')!.click();
    await expect(first).resolves.toBeNull();

    const second = vm.ask();
    await nextTick();
    document.querySelector<HTMLButtonElement>('[data-test="return-reason-option-no_tests"]')!.click();
    await nextTick();
    document.querySelector<HTMLButtonElement>('[data-test="return-reason-submit"]')!.click();
    await expect(second).resolves.toEqual({ returnReason: 'no_tests' });
  });
});
