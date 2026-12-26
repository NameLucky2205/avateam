import { describe, expect, it } from 'vitest';
import { createRulePrompt, type RulePromptContext } from './mail-rule-prompt';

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
});
