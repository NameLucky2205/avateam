import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';

const mock = vi.hoisted(() => ({
  query: vi.fn(), send: vi.fn(), scope: vi.fn(), account: vi.fn(), permission: vi.fn(), recipients: vi.fn(),
}));
vi.mock('./db.js', () => ({ pool: { query: mock.query }, runWithAccount: mock.account, currentAccountId: () => 1 }));
vi.mock('./metamodel.js', () => ({ accountId: async () => 1 }));
vi.mock('./email/provider.js', () => ({ getMailProvider: () => ({ send: mock.send }) }));
vi.mock('./records.js', () => ({ recordReadScopeSql: mock.scope }));
vi.mock('./dev/project-access.js', () => ({ projectRecordScopeSql: () => 'TRUE' }));
vi.mock('./permission-context.js', () => ({ runWithPermissionRole: mock.permission }));
vi.mock('./logger.js', () => ({ log: () => ({ error: vi.fn() }) }));
import { notificationEmailStatus, notificationEmailTick, requestNotificationEmailCode, verifyNotificationEmail } from './notification-email.js';
import { notify, setPrefs } from './notifications.js';

const ownEmail = 'qa@example.org';
const rows = (...values: unknown[]) => ({ rows: values, rowCount: values.length });
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('SMTP_HOST', 'smtp.example.org');
  vi.stubEnv('SMTP_FROM', 'system@example.org');
  mock.account.mockImplementation((_id: number, fn: () => unknown) => fn());
  mock.permission.mockImplementation((_id: number, fn: () => unknown) => fn());
  mock.scope.mockReturnValue('AND allowed_for_recipient');
  mock.recipients.mockResolvedValue([{ accountId: 1, userId: 7 }]);
});
afterEach(() => vi.unstubAllEnvs());

describe('явная подписка и проверка адреса', () => {
  it('нет служебного SMTP — нет канала и обхода очереди', async () => {
    vi.stubEnv('SMTP_HOST', '');
    expect(await notificationEmailStatus(7)).toBe('unavailable');
    await expect(requestNotificationEmailCode(7)).rejects.toMatchObject({ status: 503 });
    await notificationEmailTick(mock.recipients);
    expect(mock.recipients).not.toHaveBeenCalled();
    expect(mock.send).not.toHaveBeenCalled();
  });

  it('отключает сохранённую подписку и не разрешает включить новую при недоступном SMTP', async () => {
    vi.stubEnv('SMTP_HOST', '');
    const comment = { inApp: false, telegram: false, email: true };
    mock.query.mockResolvedValueOnce(rows({ mutedTypes: [], digestEnabled: false, channels: { comment },
      digestTime: '09:00', digestDays: [1] })).mockResolvedValue(rows());
    const updated = await setPrefs(7, { channels: { comment: { ...comment, email: false } } });
    expect(updated.channels.comment?.email).toBe(false);
    await expect(setPrefs(7, { channels: { comment } })).rejects.toMatchObject({ status: 400 });
    expect(mock.send).not.toHaveBeenCalled();
  });

  it('письма без согласия не ставятся в очередь, настройка без подтверждения отклоняется', async () => {
    mock.query.mockResolvedValue(rows());
    await notify(1, 7, 'comment', 'Новый комментарий', 4);
    const insert = mock.query.mock.calls.find(([sql]) => sql.includes('INSERT INTO notifications'))![0];
    expect(insert).toContain("p.channels->$3->>'email'='true'");
    expect(insert).toContain('p.email_verified_address=u.email');
    expect(insert).toContain("p.channels->$3->>'browser'");
    await expect(setPrefs(7, { channels: { comment: { inApp: false, telegram: false, email: true } } }))
      .rejects.toMatchObject({ status: 400 });
    expect(mock.send).not.toHaveBeenCalled();
  });

  it('запрос кода связан с активным получателем, хранит только хеш, повтор ограничен', async () => {
    mock.query.mockResolvedValueOnce(rows({ email: ownEmail })).mockResolvedValueOnce(rows());
    await requestNotificationEmailCode(7);
    const [sql, params] = mock.query.mock.calls[0]!;
    expect(sql).toContain('u.account_id=$1 AND u.id=$2');
    expect(sql).toContain("interval '15 minutes'");
    const message = mock.send.mock.calls[0]![0];
    expect(message.to).toEqual([ownEmail]);
    const code = message.text.match(/[0-9a-f]{24}/)[0];
    expect(params).toEqual([1, 7, createHash('sha256').update(code).digest('hex')]);
    await expect(requestNotificationEmailCode(7)).rejects.toMatchObject({ status: 429 });
    expect(mock.send).toHaveBeenCalledOnce();
  });

  it('не рассылает код на несколько адресов или на некорректный адрес', async () => {
    mock.query.mockResolvedValueOnce(rows({ email: 'a@example.org,b@example.org' }));
    await expect(requestNotificationEmailCode(7)).rejects.toMatchObject({ status: 400 });
    expect(mock.send).not.toHaveBeenCalled();
  });

  it('только действующий код для того же адреса проходит один раз и не включает события', async () => {
    const code = 'a'.repeat(24);
    mock.query.mockResolvedValueOnce(rows({ matched: false })).mockResolvedValueOnce(rows({ matched: true }))
      .mockResolvedValueOnce(rows({})).mockResolvedValueOnce(rows());
    await expect(verifyNotificationEmail(7, code)).rejects.toMatchObject({ status: 400 });
    await verifyNotificationEmail(7, code);
    expect(mock.query.mock.calls[0]![0]).toContain('email_code_attempts<5');
    const sql = mock.query.mock.calls[2]![0];
    expect(sql).toContain('email_code_address=u.email');
    expect(sql).toContain('email_code_hash=NULL');
    expect(sql).toContain("value-'email'");
    await expect(verifyNotificationEmail(7, code)).rejects.toMatchObject({ status: 400 });
    expect(mock.send).not.toHaveBeenCalled();
  });
});

describe('очередь почтовых уведомлений', () => {
  beforeEach(() => {
    mock.query.mockResolvedValueOnce(rows({ role: 'member', isStaff: true }));
  });

  it('повторно проверяет видимость, актуальный адрес и согласие, объединяет события без содержимого', async () => {
    mock.query.mockResolvedValueOnce(rows(
      { id: 8, email: ownEmail, type: 'comment', text: 'Чужой секрет' },
      { id: 9, email: ownEmail, type: 'comment' },
      { id: 10, email: null, type: 'comment' },
      { id: 11, email: ownEmail, type: 'assigned' },
      { id: 12, email: ownEmail, type: 'https://example.org/private' },
      { id: 13, email: ownEmail, type: '__proto__' },
    ));
    await notificationEmailTick(mock.recipients);
    expect(mock.account).toHaveBeenCalledWith(1, expect.any(Function));
    expect(mock.permission).toHaveBeenCalledWith(7, expect.any(Function));
    expect(mock.query.mock.calls[0]![0]).toContain("interval '15 minutes'");
    const sql = mock.query.mock.calls[1]![0];
    for (const fragment of ['allowed_for_recipient', 'p.email_verified_address=u.email', "->>'email'='true'",
      'NOT n.type=ANY(p.muted_types)', 'n.read_at IS NULL', 'n.created_at >= p.email_verified_at', 'r.deleted_at IS NULL']) {
      expect(sql).toContain(fragment);
    }
    expect(mock.send).toHaveBeenCalledOnce();
    expect(mock.send).toHaveBeenCalledWith(expect.objectContaining({ to: [ownEmail], autoSubmitted: true }));
    expect(JSON.stringify(mock.send.mock.calls)).not.toContain('Чужой секрет');
    expect(sql).toContain('SELECT n.id, n.type,');
    expect(mock.send.mock.calls[0]![0].text).toBe(
      'Новые уведомления Team ERP\nКомментарии: 2\nНазначения: 1\nДругие уведомления: 2',
    );
    expect(mock.query.mock.calls[2]![1]).toEqual([1, 7, [8, 9, 10, 11, 12, 13]]);
  });

  it('закрывает очередь без письма после отзыва прав, смены адреса или отказа', async () => {
    mock.query.mockResolvedValueOnce(rows({ id: 8, email: null }));
    await notificationEmailTick(mock.recipients);
    expect(mock.send).not.toHaveBeenCalled();
    expect(mock.query.mock.calls[2]![0]).toContain('SET email_pending=false');
  });

  it('при ошибке транспорта не помечает доставленным', async () => {
    mock.query.mockResolvedValueOnce(rows({ id: 8, email: ownEmail }));
    mock.send.mockRejectedValueOnce(new Error('SMTP'));
    await notificationEmailTick(mock.recipients);
    expect(mock.query).toHaveBeenCalledTimes(2);
  });

  it('подписывает уведомления базы знаний собственными названиями вместо «Другие уведомления» (#476)', async () => {
    mock.query.mockResolvedValueOnce(rows(
      { id: 21, email: ownEmail, type: 'kb_ack_requested' },
      { id: 22, email: ownEmail, type: 'kb_review_due' },
      { id: 23, email: ownEmail, type: 'kb_article_requested' },
      { id: 24, email: ownEmail, type: 'kb_article_outdated' },
    ));
    await notificationEmailTick(mock.recipients);
    expect(mock.send).toHaveBeenCalledOnce();
    expect(mock.send.mock.calls[0]![0].text).toBe([
      'Новые уведомления Team ERP',
      'Ознакомление со статьёй БЗ: 1',
      'Проверка статьи БЗ: 1',
      'Запрос статьи в БЗ: 1',
      'Статья БЗ устарела: 1',
    ].join('\n'));
  });
});
