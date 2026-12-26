import { shallowRef } from 'vue';
import type { MailAccountScope, MailFolderKey, MailRuleApplication } from '../api';

export interface RulePromptContext {
  pattern: string;
  target: string;
  /** Все действия правила словами — когда их больше, чем одна полка. */
  actions?: string;
  /** Правило перекладывает письма в папку: существующие тоже переедут. */
  movesFolder?: boolean;
  /** Адрес ящика, которым ограничено правило; не задан — все ящики. */
  ruleMailbox?: string;
  account: MailAccountScope;
  folder: MailFolderKey;
  folderLabel: string;
  accounts: Array<{ id: number; email: string }>;
}

/** A dismissed question cancels the save; it never means "new mail only". */
export function createRulePrompt() {
  const pending = shallowRef<RulePromptContext | null>(null);
  let resolve: ((choice: MailRuleApplication | null) => void) | null = null;
  function finish(choice: MailRuleApplication | null): void {
    const done = resolve;
    resolve = null;
    pending.value = null;
    done?.(choice);
  }
  function ask(context: RulePromptContext): Promise<MailRuleApplication | null> {
    finish(null);
    pending.value = context;
    return new Promise((done) => { resolve = done; });
  }
  return { pending, ask, finish };
}

export const mailRulePrompt = createRulePrompt();
