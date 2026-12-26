import { beforeEach, describe, expect, it, vi } from 'vitest';
const { query, can, rights } = vi.hoisted(() => ({ query: vi.fn(), can: vi.fn(), rights: vi.fn() }));
vi.mock('../db.js', () => ({ pool: { query }, runWithAccount: (_account: number, fn: () => unknown) => fn() }));
vi.mock('../permission-context.js', () => ({ runWithPermissionRole: (_user: number, fn: () => unknown) => fn() }));
vi.mock('../permissions.js', () => ({ can }));
vi.mock('../records.js', () => ({ recordReadScopeSql: () => '', rightsOfViewer: rights }));
import { linkMessageToDeal } from './contact-link.js';

const message = { subject: 'Вопрос', text: 'Ответьте', fromName: null, fromEmail: 'client@example.com', direction: 'in' as const };
beforeEach(() => { vi.resetAllMocks(); can.mockResolvedValue(true); rights.mockResolvedValue({ edit: true }); });
describe('привязка письма к сделке', () => {
  it('при двух сделках ветки не угадывает и не записывает письмо', async () => {
    query.mockResolvedValueOnce({ rows: [{ userId: 1, role: 'member', isStaff: true }] }).mockResolvedValueOnce({ rows: [{ id: 2 }, { id: 3 }] });
    expect(await linkMessageToDeal(1, 20, 10, message)).toBeNull();
    expect(query).toHaveBeenCalledTimes(2);
  });
  it('записывает письмо в единственную доступную открытую сделку', async () => {
    query.mockResolvedValueOnce({ rows: [{ userId: 1, role: 'member', isStaff: true }] }).mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ id: 5 }] }).mockResolvedValueOnce({ rows: [], rowCount: 1 });
    expect(await linkMessageToDeal(1, 20, 10, message)).toBe(5);
    expect(query.mock.calls[3]?.[1]?.[0]).toBe(5);
  });
  it('наблюдателю и пользователю без права правки не публикует содержимое письма', async () => {
    query.mockResolvedValueOnce({ rows: [{ userId: 1, role: 'member', isStaff: true }] }).mockResolvedValueOnce({ rows: [{ id: 5 }] });
    rights.mockResolvedValue({ edit: false });
    expect(await linkMessageToDeal(1, 20, 10, message)).toBeNull();
    expect(query).toHaveBeenCalledTimes(2);
  });
});
