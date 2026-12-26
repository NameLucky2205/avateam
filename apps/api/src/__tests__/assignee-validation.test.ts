import { describe, expect, it, vi, beforeEach } from 'vitest';
const query = vi.hoisted(() => vi.fn());
vi.mock('../db.js', () => ({ pool: { query } }));
import { assertAssignableUsers } from '../assignee-validation.js';
beforeEach(() => query.mockReset());
describe('назначение сотрудников (GitLab #184)', () => {
  it('пустой список разрешает снятие, не проверяя удаляемых сотрудников', async () => {
    await assertAssignableUsers(1, []);
    expect(query).not.toHaveBeenCalled();
  });
  it('заблокированный сотрудник отклоняет весь список, активные не назначаются частично', async () => {
    query.mockResolvedValue({ rows: [{ id: '1', status: 'active' }, { id: '2', status: 'blocked' }] });
    await expect(assertAssignableUsers(7, [1, 2])).rejects.toMatchObject({ status: 400, message: expect.stringContaining('заблокирован') });
    expect(query).toHaveBeenCalledWith(expect.stringContaining('account_id=$1'), [7, [1, 2]]);
  });
  it('не существует / другой аккаунт — понятный отказ', async () => {
    query.mockResolvedValue({ rows: [] });
    await expect(assertAssignableUsers(1, [99])).rejects.toMatchObject({ status: 400 });
  });
  it('не разрешает назначить служебную учётку, даже если статус активный', async () => {
    query.mockResolvedValue({ rows: [
      { id: 1, status: 'active', canBeAssignee: true },
      { id: 2, status: 'active', canBeAssignee: false },
    ] });
    await expect(assertAssignableUsers(7, [1, 2])).rejects.toMatchObject({
      status: 400, message: expect.stringContaining('Служебную'),
    });
    const sql = query.mock.calls[0]![0];
    expect(sql).toContain("login = 'agent'");
    expect(sql).toContain("lower(btrim(COALESCE(email, ''))) = 'agent@avateam.local'");
    expect(sql).toContain("type = 'user'");
    expect(sql).not.toContain('kind');
  });
  it('новый запрет не меняет правила наблюдения или участия', async () => {
    query.mockResolvedValue({ rows: [{ id: 2, status: 'active', canBeAssignee: false }] });
    await expect(assertAssignableUsers(7, [2], { role: 'auditor' })).resolves.toBeUndefined();
    await expect(assertAssignableUsers(7, [2], { role: 'participant' })).resolves.toBeUndefined();
  });
  it('активные сотрудники и агенты проходят, повторы не размножаются', async () => {
    query.mockResolvedValue({ rows: [{ id: 1, status: 'active' }] });
    await expect(assertAssignableUsers(1, [1, 1])).resolves.toBeUndefined();
    expect(query.mock.calls[0]![1]).toEqual([1, [1]]);
  });
});
