import { describe, expect, it, vi } from 'vitest';

vi.mock('../auth', async () => {
  const { ref } = await import('vue');
  return { token: ref<string | null>('session-a'), currentUser: ref<{ id: number } | null>({ id: 1 }) };
});

import { currentUser, token } from '../auth';
import { createRulePrompt, mailRulePrompt, type RulePromptContext } from './mail-rule-prompt';

const context: RulePromptContext = {
  pattern: 'sender@example.com', target: 'Переписка', account: 42,
  folder: 'archive', folderLabel: 'Архив', accounts: [{ id: 42, email: 'me@example.com' }],
};

describe('явный вопрос о применении почтового правила', () => {
  it('закрытие отменяет сохранение, а не выбирает только новые письма', async () => {
    const prompt = createRulePrompt();
    const result = prompt.ask(context);
    expect(prompt.pending.value).toEqual(context);
    prompt.finish(null);
    expect(await result).toBeNull();
    expect(prompt.pending.value).toBeNull();
  });

  it('возвращает выбор всего ящика и сохраняет явное решение о ручных полках', async () => {
    const prompt = createRulePrompt();
    const result = prompt.ask(context);
    const choice = { applyToExisting: true, existingAccount: 42, existingFolder: null, overrideManual: true };
    prompt.finish(choice);
    expect(await result).toEqual(choice);
  });

  it('второй вопрос отменяет первый; следующий выбор не запускает две операции', async () => {
    const prompt = createRulePrompt();
    const first = prompt.ask(context);
    const second = prompt.ask({ ...context, pattern: 'other@example.com' });
    expect(await first).toBeNull();
    prompt.finish({ applyToExisting: false });
    expect(await second).toEqual({ applyToExisting: false });
  });

  it('выход или смена пользователя сбрасывает pending и отменяет ожидающий вопрос (#503)', async () => {
    const first = mailRulePrompt.ask(context);
    expect(mailRulePrompt.pending.value).toEqual(context);

    token.value = null;
    expect(mailRulePrompt.pending.value).toBeNull();
    expect(await first).toBeNull();

    token.value = 'session-b';
    currentUser.value = { id: 2 } as never;
    const second = mailRulePrompt.ask(context);
    expect(mailRulePrompt.pending.value).toEqual(context);

    currentUser.value = { id: 3 } as never;
    expect(mailRulePrompt.pending.value).toBeNull();
    expect(await second).toBeNull();
  });
});
