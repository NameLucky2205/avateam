import { describe, expect, it } from 'vitest';
import { currentAccountId, runWithAccount } from '../src/db.js';
import { withTestAccount } from './account-context.js';

describe('контекст аккаунта старых DB-фикстур', () => {
  it('подставляет seed-аккаунт только на время вызова без контекста', () => {
    const read = withTestAccount((value: string) => ({ value, account: currentAccountId() }));
    expect(read('fixture')).toEqual({ value: 'fixture', account: 1 });
    expect(currentAccountId()).toBeNull();
  });
  it('сохраняет явно выбранный tenant и не переносит его в параллельную фикстуру', async () => {
    const read = withTestAccount(async () => { await Promise.resolve(); return currentAccountId(); });
    expect(await Promise.all([runWithAccount(77, () => read()), read()])).toEqual([77, 1]);
    expect(currentAccountId()).toBeNull();
  });
});
