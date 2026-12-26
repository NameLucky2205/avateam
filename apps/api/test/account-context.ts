import { currentAccountId, runWithAccount } from '../src/db.js';

/** Старые DB-фикстуры используют seed-аккаунт 1; явный tenant всегда сохраняется. */
export function withTestAccount<Args extends unknown[], Result>(operation: (...args: Args) => Result): (...args: Args) => Result {
  return (...args) => currentAccountId() == null
    ? runWithAccount(1, () => operation(...args)) : operation(...args);
}
