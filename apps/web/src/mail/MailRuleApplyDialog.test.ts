// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import MailRuleApplyDialog from './MailRuleApplyDialog.vue';
import { mailRulePrompt } from './mail-rule-prompt';

let app: App | null = null;
let host: HTMLDivElement;

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

afterEach(() => {
  mailRulePrompt.finish(null);
  app?.unmount();
  app = null;
  host?.remove();
  document.body.innerHTML = '';
});

describe('MailRuleApplyDialog: фиксация ящика для mailbox-scoped правил (#471)', () => {
  it('для правила одного ящика блокирует выбор другого ящика и передаёт existingAccount этого ящика', async () => {
    host = document.createElement('div');
    document.body.append(host);
    app = createApp(MailRuleApplyDialog);
    app.mount(host);
    await flush();

    const choicePromise = mailRulePrompt.ask({
      pattern: 'promo.example',
      target: 'Корзина',
      actions: 'в «Корзину»',
      movesFolder: true,
      ruleMailbox: 'sales@example.com',
      account: 42,
      folder: 'inbox',
      folderLabel: 'Входящие',
      accounts: [
        { id: 42, email: 'sales@example.com' },
        { id: 99, email: 'ceo@example.com' },
      ],
    });
    await flush();

    const locked = document.body.querySelector('[data-testid="mail-rule-apply-locked-mailbox"]');
    expect(locked?.textContent?.trim()).toBe('sales@example.com');
    expect(document.body.querySelector('[role="combobox"]')).toBeNull();

    const applyAllBtn = Array.from(document.body.querySelectorAll('button'))
      .find((b) => b.textContent?.includes('Применить ко всему ящику'));
    expect(applyAllBtn).toBeDefined();
    applyAllBtn!.click();

    await expect(choicePromise).resolves.toEqual({
      applyToExisting: true,
      existingAccount: 42,
      existingFolder: null,
      overrideManual: true,
    });
  });

  it('для правила без привязки к ящику оставляет выбор ящика доступным', async () => {
    host = document.createElement('div');
    document.body.append(host);
    app = createApp(MailRuleApplyDialog);
    app.mount(host);
    await flush();

    void mailRulePrompt.ask({
      pattern: 'promo.example',
      target: 'Рассылки',
      account: null,
      folder: 'inbox',
      folderLabel: 'Входящие',
      accounts: [
        { id: 42, email: 'sales@example.com' },
        { id: 99, email: 'ceo@example.com' },
      ],
    });
    await flush();

    expect(document.body.querySelector('[data-testid="mail-rule-apply-locked-mailbox"]')).toBeNull();
    expect(document.body.querySelector('[role="combobox"]')).not.toBeNull();
  });
});
