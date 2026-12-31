import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Привязка входящего письма к записи по теме.
 *
 * Было: тема разбиралась по четырём образцам, включая голое «#123» и
 * «TASK-123». Письмо «Счёт #12345» уходило в ленту чужой записи 12345, а
 * «TASK-190» — в запись 190, хотя TASK-n — метка старой доски Backlog
 * (data._backlogId), а не номер записи. Стало: принимается только тег
 * «[#номер]» — номер записи в той же записи, что использует сама система
 * («#номер» в интерфейсе, упоминаниях и коммитах), а скобки делают его
 * тегом, а не числом из текста.
 */
vi.mock('../db.js', () => ({ pool: { query: vi.fn() } }));
vi.mock('../metamodel.js', () => ({ accountId: vi.fn(async () => 1) }));
vi.mock('./bindings.js', () => ({
  normalizeAddress: (address: string) => {
    const trimmed = address.trim();
    const open = trimmed.lastIndexOf('<');
    const close = open >= 0 ? trimmed.indexOf('>', open + 1) : -1;
    const bare = open >= 0 && close > open ? trimmed.slice(open + 1, close) : trimmed;
    return bare.trim().toLowerCase();
  },
  resolveBindingDecision: vi.fn(async () => ({ status: 'none' })),
  isRecordBindingSenderAllowed: vi.fn(async () => true),
}));
vi.mock('../notifications.js', () => ({ notifyMany: vi.fn() }));

const { pool } = await import('../db.js');
const { isRecordBindingSenderAllowed, resolveBindingDecision } = await import('./bindings.js');
const {
  appendInboundToRecord,
  parseSubjectRecordTag,
  resolveInboundTarget,
  resolveInboundTargetDecision,
} = await import('./record-inbox.js');

describe('тег записи в теме письма', () => {
  it('принимает «[#номер]» в любом месте темы', () => {
    expect(parseSubjectRecordTag('[#58612]')).toBe(58612);
    expect(parseSubjectRecordTag('Re: [#123] Вопрос по договору')).toBe(123);
    expect(parseSubjectRecordTag('Fwd: Re: акт сверки [#7]')).toBe(7);
  });

  it('номер из текста темы — не тег: «Счёт #12345» никуда не привязывается', () => {
    expect(parseSubjectRecordTag('Счёт #12345')).toBeNull();
    expect(parseSubjectRecordTag('#12345')).toBeNull();
    expect(parseSubjectRecordTag('Заказ №12345 от 01.10')).toBeNull();
  });

  it('TASK-n — метка старой доски, а не номер записи', () => {
    expect(parseSubjectRecordTag('TASK-190')).toBeNull();
    expect(parseSubjectRecordTag('[TASK-190] починить вход')).toBeNull();
  });

  it('мусор вместо номера не принимается', () => {
    expect(parseSubjectRecordTag('[#0]')).toBeNull();
    expect(parseSubjectRecordTag('[# 12]')).toBeNull();
    expect(parseSubjectRecordTag('[#12345678901]')).toBeNull();
    expect(parseSubjectRecordTag('')).toBeNull();
    expect(parseSubjectRecordTag(undefined)).toBeNull();
  });
});

describe('resolveInboundTarget по теме', () => {
  beforeEach(() => {
    // Любая спрошенная запись «существует»: если тема разобралась в номер,
    // письмо привязалось бы — тест увидит это по ответу.
    vi.mocked(pool.query).mockReset().mockResolvedValue({ rows: [{ typeKey: 'deal' }] } as never);
    vi.mocked(resolveBindingDecision).mockReset().mockResolvedValue({ status: 'none' });
    vi.mocked(isRecordBindingSenderAllowed).mockReset().mockResolvedValue(true);
  });

  it('«Счёт #12345» на обычный адрес не привязывается к записи 12345', async () => {
    await expect(resolveInboundTarget('billing@example.com', 'Счёт #12345', 'buh@client.ru')).resolves.toBeNull();
    expect(pool.query).not.toHaveBeenCalled();
  });

  it('тег «[#12345]» привязывает письмо к записи аккаунта с source=subject_tag и фильтром deleted_at/delete_requested_at', async () => {
    await expect(resolveInboundTarget('billing@example.com', 'Re: [#12345] Счёт', 'buh@client.ru'))
      .resolves.toEqual({ recordId: 12345, typeKey: 'deal', source: 'subject_tag' });
    const [sql, params] = vi.mocked(pool.query).mock.calls[0] as [string, unknown[]];
    expect(params).toEqual([12345, 1]);
    expect(sql).toContain('r.deleted_at IS NULL');
    expect(sql).toContain('r.delete_requested_at IS NULL');
  });

  it('виртуальный адрес записи проверяет deleted_at IS NULL и delete_requested_at IS NULL', async () => {
    await expect(resolveInboundTargetDecision('deal-12345@inbox.avateam.app', 'Тема', 'buh@client.ru'))
      .resolves.toEqual({ status: 'matched', target: { recordId: 12345, typeKey: 'deal', source: 'record_address' } });
    const [sql, params] = vi.mocked(pool.query).mock.calls[0] as [string, unknown[]];
    expect(params).toEqual([12345, 1, 'deal']);
    expect(sql).toContain('r.deleted_at IS NULL');
    expect(sql).toContain('r.delete_requested_at IS NULL');
  });

  it('тег «[#12345]» НЕ обходит отказ белого списка привязки (#638)', async () => {
    vi.mocked(resolveBindingDecision).mockResolvedValueOnce({
      status: 'rejected',
      bindingId: 7,
      address: 'qa-test@example.com',
    });

    await expect(resolveInboundTargetDecision('qa-test@example.com', 'Re: [#12345] Тест', 'other@example.com'))
      .resolves.toEqual({ status: 'rejected' });
    expect(pool.query).not.toHaveBeenCalled();
  });

  it('тег «[#12345]» на посторонний адрес возвращает rejected, если целевая запись защищена белым списком привязки (#638)', async () => {
    vi.mocked(isRecordBindingSenderAllowed).mockResolvedValueOnce(false);

    await expect(resolveInboundTargetDecision('other-inbox@example.com', 'Re: [#12345] Тест', 'outsider@evil.ru'))
      .resolves.toEqual({ status: 'rejected' });
    expect(isRecordBindingSenderAllowed).toHaveBeenCalledWith(12345, 'outsider@evil.ru');
  });

  it('разрешённый отправитель активной привязки получает настройки привязки (asComment, autoReply, source=binding) (#638)', async () => {
    vi.mocked(resolveBindingDecision).mockResolvedValueOnce({
      status: 'matched',
      binding: {
        bindingId: 7,
        address: 'qa-test@example.com',
        recordId: 12345,
        asComment: true,
        autoReply: { text: 'Приняли' },
      },
    });

    await expect(resolveInboundTarget('qa-test@example.com', 'Re: [#12345] Тест', 'allowed@example.com'))
      .resolves.toEqual({
        recordId: 12345,
        typeKey: 'deal',
        source: 'binding',
        asComment: true,
        autoReply: {
          bindingId: 7,
          bindingAddress: 'qa-test@example.com',
          config: { text: 'Приняли' },
        },
      });
  });

  it('appendInboundToRecord записывает source в payload действия', async () => {
    const clientQuery = vi.fn()
      .mockResolvedValueOnce({ rows: [{ id: 88 }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] });
    await appendInboundToRecord(
      { query: clientQuery } as never,
      1,
      12345,
      { subject: 'Re: [#12345]', text: 'Hello', from: { email: 'a@b.ru' } },
      { externalId: '<m@b.ru>', source: 'subject_tag' },
    );
    const payload = JSON.parse(String(clientQuery.mock.calls[0]?.[1]?.[2])) as Record<string, unknown>;
    expect(payload.source).toBe('subject_tag');
  });
});
