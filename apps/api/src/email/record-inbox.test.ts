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
vi.mock('./bindings.js', () => ({ resolveBinding: vi.fn(async () => null) }));
vi.mock('../notifications.js', () => ({ notifyMany: vi.fn() }));

const { pool } = await import('../db.js');
const { parseSubjectRecordTag, resolveInboundTarget } = await import('./record-inbox.js');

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
  });

  it('«Счёт #12345» на обычный адрес не привязывается к записи 12345', async () => {
    await expect(resolveInboundTarget('billing@example.com', 'Счёт #12345', 'buh@client.ru')).resolves.toBeNull();
    expect(pool.query).not.toHaveBeenCalled();
  });

  it('тег «[#12345]» привязывает письмо к записи аккаунта', async () => {
    await expect(resolveInboundTarget('billing@example.com', 'Re: [#12345] Счёт', 'buh@client.ru'))
      .resolves.toEqual({ recordId: 12345, typeKey: 'deal' });
    expect(vi.mocked(pool.query).mock.calls[0]?.[1]).toEqual([12345, 1]);
  });
});
