import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NextFunction, Request, Response } from 'express';
import { pool, runWithAccount } from '../db.js';
import { channelsRouter } from './routes.js';
import { deliveryPayload } from './bots/reply.js';
import { ZodError } from 'zod';
import * as enrichment from './rostelecom-enrichment.js';
import { communicationQueueDetail, listCommunicationQueue } from './communication-queue.js';

afterEach(() => vi.restoreAllMocks());

/** Router contract without opening a socket or connecting to a database. */
async function requestQueue(options: { method?: string; path?: string; body?: unknown; query?: Record<string, unknown>; auth?: boolean; staff?: boolean } = {}): Promise<{ status: number; body: unknown }> {
  return new Promise((resolve) => {
    let status = 200;
    const req = {
      method: options.method ?? 'GET', url: options.path ?? '/inbound/queue', originalUrl: '/api/inbound/queue',
      query: options.query ?? { status: 'needs_reply' }, headers: {}, body: options.body,
      ip: '127.0.0.1', socket: { remoteAddress: '127.0.0.1' }, app: { get: () => false },
      auth: options.auth === false ? undefined : { accountId: 1, userId: 1, role: 'owner', isStaff: options.staff !== false },
    } as unknown as Request;
    const headers = new Map<string, unknown>();
    const resObj = {
      headersSent: false,
      setHeader(name: string, value: unknown) { headers.set(name.toLowerCase(), value); return resObj; },
      getHeader(name: string) { return headers.get(name.toLowerCase()); },
      status(code: number) { status = code; return resObj; },
      json(body: unknown) { resObj.headersSent = true; resolve({ status, body }); return resObj; },
    };
    const res = resObj as unknown as Response;
    runWithAccount(1, () => (channelsRouter as unknown as { handle(req: Request, res: Response, next: NextFunction): void }).handle(req, res, ((error?: unknown) => {
      resolve({ status: error instanceof ZodError ? 400 : error ? Number((error as { status?: number }).status ?? 500) : 404, body: error });
    }) as NextFunction));
  });
}

describe('единая очередь коммуникаций', () => {
  it('возвращает серверную страницу ожидающих ответа вместо отсутствующего маршрута', async () => {
    vi.spyOn(pool, 'query').mockResolvedValue({ rows: [], rowCount: 0 } as never);
    const result = await requestQueue();
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      entries: [], total: 0, counts: { all: 0, needsReply: 0, inProgress: 0, handled: 0 },
    });
  });

  it('требует сессию до чтения журнала', async () => {
    const query = vi.spyOn(pool, 'query');
    expect((await requestQueue({ auth: false })).status).toBe(401);
    expect(query).not.toHaveBeenCalled();
  });
  it.each([
    { status: 'closed' }, { channel: 'sms' }, { limit: 0 }, { offset: -1 }, { response: 'viewed' },
    { outcome: 'ringing' }, { botId: 'not-a-number' }, { from: 'not-a-date' },
  ])('проверяет фильтры до запроса к данным: %j', async (query) => {
    const db = vi.spyOn(pool, 'query');
    expect((await requestQueue({ query })).status).toBe(400);
    expect(db).not.toHaveBeenCalled();
  });
  it('не принимает перевёрнутый период и ошибочный идентификатор', async () => {
    expect((await requestQueue({ query: { from: '2026-11-21', to: '2026-11-20' } })).status).toBe(400);
    expect((await requestQueue({ path: '/inbound/queue/not-an-id' })).status).toBe(400);
  });
  it('внешний пользователь не отмечает обращение обработанным', async () => {
    const db = vi.spyOn(pool, 'query');
    expect((await requestQueue({ method: 'POST', path: '/inbound/queue/10/handling', staff: false,
      body: { state: 'handled', note: 'Связались' } })).status).toBe(403);
    expect(db).not.toHaveBeenCalled();
  });

  it('сохраняет линию отправки, чтобы ответ через другой номер или ящик не закрывал входящее', () => {
    expect(deliveryPayload({ channel: 'whatsapp', to: 'chat-7', botId: 3, via: 'line-2' }, { channel: 'whatsapp' }))
      .toMatchObject({ botId: 3, via: 'line-2' });
    expect(deliveryPayload({ channel: 'email', to: 'client@example.ru', botId: null, via: '11' },
      { channel: 'email', mail: { messageId: 42, subject: 'Ответ клиенту' } }))
      .toMatchObject({ via: '11', messageId: 42 });
  });
});

const item = {
  actionId: 10, recordId: 20, recordTitle: 'Нужна помощь', recordTypeKey: 'ticket', channel: 'phone', direction: 'in',
  text: 'Звонок клиента', occurredAt: '2026-11-20T10:00:00Z', receivedAt: '2026-11-20T10:00:00Z',
  contactId: 30, contactTitle: 'Клиент', companyTitle: null, botId: null, via: null, recipient: '70000000000',
  assignees: [{ id: 7, name: 'Оператор' }], responseStatus: 'unknown', processingStatus: 'needs_reply',
  ticketStatusKey: 'new', ticketStatusTitle: 'Новое', ticketStatusActive: true,
  payload: { call: { sessionId: 's', outcome: 'answered', answerEvidence: 'pbx', outcomeSource: 'call_info' }, privateField: 'keep-internal' },
};
const owner = { userId: 1, role: 'owner' as const, isStaff: true };

describe('страницы и подробности очереди', () => {
  it('считает статусы выбранного канала, сохраняя счётчики других каналов', async () => {
    vi.spyOn(pool, 'query').mockImplementation(async (sql) => ({ rowCount: 1, rows:
      sql.includes('GROUP BY channel,"processingStatus"')
        ? [{ channel: 'phone', processingStatus: 'needs_reply', n: 1 }, { channel: 'email', processingStatus: 'handled', n: 2 }]
        : sql.includes('SELECT * FROM queue') ? [item] : [] } as never));
    const result = await runWithAccount(1, () => listCommunicationQueue(owner, { channel: 'phone', status: 'needs_reply' }));
    expect(result.total).toBe(1);
    expect(result.counts).toEqual({ all: 1, needsReply: 1, inProgress: 0, handled: 0, byChannel: { phone: 1, email: 2 } });
    expect(result.entries[0]).toMatchObject({ response: { status: 'unknown', answeredBy: null, answeredAt: null },
      processing: { status: 'needs_reply', assignees: [{ id: 7, name: 'Оператор' }] }, call: { answerEvidence: 'pbx' } });
  });
  it('поставленный в очередь ответ не имеет метаданных состоявшегося ответа', async () => {
    vi.spyOn(pool, 'query').mockImplementation(async (sql) => ({ rowCount: 1, rows:
      sql.includes('GROUP BY channel,"processingStatus"') ? [{ channel: 'email', processingStatus: 'needs_reply', n: 1 }]
        : sql.includes('SELECT * FROM queue') ? [{ ...item, channel: 'email', payload: {}, responseStatus: 'queued',
          answeredById: 7, answeredByName: 'Оператор', answeredAt: '2026-11-20T10:02:00Z', answerActionId: 11 }] : [] } as never));
    const result = await runWithAccount(1, () => listCommunicationQueue(owner, {}));
    expect(result.entries[0]?.response).toEqual({ status: 'queued', answeredAt: null, answeredBy: null, answerActionId: null });
  });
  it('подробности показывают автора и доставку, но не отдают необработанный payload и не меняют обработку', async () => {
    const query = vi.spyOn(pool, 'query').mockImplementation(async (sql) => ({ rowCount: 1, rows:
      sql.includes('SELECT * FROM queue') ? [item]
        : sql.includes('count(*) OVER()') ? [{ actionId: 11, type: 'message', channel: 'telegram', direction: 'out', text: 'Ответ клиенту',
          occurredAt: '2026-11-20T10:02:00Z', authorId: 7, authorName: 'Оператор', delivery: 'sent', timelineTotal: 1,
          payload: { privateField: 'keep-internal' } }] : [] } as never));
    const detail = await runWithAccount(1, () => communicationQueueDetail(owner, 10));
    expect(detail.timeline[0]).toMatchObject({ actionId: 11, author: { id: 7, name: 'Оператор' }, delivery: 'sent' });
    expect(detail.timelineTotal).toBe(1); expect(detail.hasMoreTimeline).toBe(false);
    expect(JSON.stringify(detail)).not.toContain('keep-internal');
    expect(query.mock.calls.some(([sql]) => /^(INSERT|UPDATE|DELETE)/.test(sql))).toBe(false);
  });
});


describe('безопасное уточнение деталей звонка', () => {
  it('сначала проверяет видимость, затем уточняет и заново читает ответ', async () => {
    const order: string[] = []; let refreshed = false;
    vi.spyOn(enrichment,'refreshRostelecomAction').mockImplementation(async () => { order.push('refresh'); refreshed = true; return true; });
    vi.spyOn(pool,'query').mockImplementation(async (sql) => {
      if (sql.includes('SELECT * FROM queue')) {
        order.push('visible'); return { rows: [{ ...item, responseStatus: refreshed ? 'answered' : 'unknown',
          processingStatus: refreshed ? 'handled' : 'needs_reply' }], rowCount: 1 } as never;
      }
      return { rows: [], rowCount: 0 } as never;
    });
    const result = await runWithAccount(1,() => communicationQueueDetail(owner,10));
    expect(order).toEqual(['visible','refresh','visible']);
    expect(result.entry.response.status).toBe('answered');
  });
  it('недоступное действие не запускает запрос РТК', async () => {
    const refresh = vi.spyOn(enrichment,'refreshRostelecomAction').mockResolvedValue(false);
    vi.spyOn(pool,'query').mockResolvedValue({ rows: [], rowCount: 0 } as never);
    await expect(runWithAccount(1,() => communicationQueueDetail(owner,999))).rejects.toMatchObject({ status: 404 });
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe('права наблюдателя записи в очереди и при повторе записи разговора (#574)', () => {
  it('наблюдатель записи получает canHandle=false, canTake=false, canReply=false даже на ничьём открытом обращении', async () => {
    const query = vi.spyOn(pool, 'query').mockImplementation(async (sql) => ({
      rowCount: 1,
      rows: sql.includes('GROUP BY channel,"processingStatus"')
        ? [{ channel: 'phone', processingStatus: 'needs_reply', n: 1 }]
        : sql.includes('SELECT * FROM queue')
          ? [{ ...item, channel: 'telegram', assignees: [], isViewerAuditor: true }]
          : [],
    } as never));
    const result = await runWithAccount(1, () => listCommunicationQueue(owner, {}));
    expect(result.entries[0]?.permissions).toEqual({ canTake: false, canHandle: false, canReply: false });
    const selectSql = query.mock.calls.find(([sql]) => String(sql).includes('SELECT * FROM queue'))?.[0];
    expect(String(selectSql)).toContain("aud.role='auditor'");
  });

  it('POST /inbound/calls/:actionId/recording/retry отклоняет наблюдателя записи с 403', async () => {
    vi.spyOn(pool, 'query').mockImplementation(async (sql) => {
      const s = String(sql);
      if (s.includes('FROM record_actions a JOIN records r') && s.includes('phone_call_recordings')) {
        return { rows: [{ recordId: 20, status: 'failed', storageKey: null, mimeType: null, size: null }], rowCount: 1 } as never;
      }
      if (s.includes('FROM records r WHERE r.id=$1')) {
        return { rows: [{ '?column?': 1 }], rowCount: 1 } as never;
      }
      if (s.includes('SELECT a.record_id AS "recordId"')) {
        return { rows: [{ recordId: 20 }], rowCount: 1 } as never;
      }
      if (s.includes("FROM record_assignees WHERE record_id=$1 AND user_id=$2 AND role='auditor'")) {
        return { rows: [{ '?column?': 1 }], rowCount: 1 } as never;
      }
      return { rows: [], rowCount: 0 } as never;
    });
    const result = await requestQueue({ method: 'POST', path: '/inbound/calls/10/recording/retry', query: {} });
    expect(result.status).toBe(403);
  });
});
