import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';

const mocks = vi.hoisted(() => ({
  callRecordingFor: vi.fn(),
  sendStoredFile: vi.fn(),
  recordAuthEvent: vi.fn(async () => undefined),
  auditInfo: vi.fn(),
}));

vi.mock('./call-recordings.js', () => ({
  callRecordingFor: mocks.callRecordingFor,
  processDueCallRecordings: vi.fn(async () => 0),
  retryCallRecording: vi.fn(async () => false),
}));
vi.mock('../files/send-stored.js', () => ({ sendStoredFile: mocks.sendStoredFile }));
vi.mock('../security/login-guard.js', async (original) => ({
  ...await original<object>(),
  recordAuthEvent: mocks.recordAuthEvent,
}));
vi.mock('../logger.js', () => ({
  log: (module: string) => ({
    info: module === 'audit' ? mocks.auditInfo : vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const { channelsRouter } = await import('./routes.js');

function requestRecording(actionId: string): Promise<{ status: number; body?: unknown; headers: Record<string, string> }> {
  return new Promise((resolve) => {
    let status = 200;
    const headers: Record<string, string> = {};
    const req = {
      method: 'GET',
      url: `/inbound/calls/${actionId}/recording`,
      originalUrl: `/api/inbound/calls/${actionId}/recording`,
      headers: { 'user-agent': 'VitestBrowser/1.0' },
      ip: '::ffff:198.51.100.12',
      auth: { sessionId: 5, accountId: 3, userId: 42, login: 'operator', name: 'Оператор', role: 'member', isStaff: true },
    } as unknown as Request;
    const res = {
      status(code: number) { status = code; return this; },
      setHeader(name: string, value: string) { headers[name.toLowerCase()] = value; return this; },
      json(body: unknown) { resolve({ status, body, headers }); return this; },
    } as unknown as Response;
    mocks.sendStoredFile.mockImplementationOnce(() => { resolve({ status, headers }); });
    (channelsRouter as unknown as { handle(req: Request, res: Response, next: NextFunction): void }).handle(req, res, ((err?: unknown) => {
      resolve({ status: err instanceof ZodError ? 400 : err ? Number((err as { status?: number }).status ?? 500) : 404, body: err, headers });
    }) as NextFunction);
  });
}

describe('аудит прослушивания записи разговора (152-ФЗ, #299)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('GET /inbound/calls/:actionId/recording пишет аудит в pino и auth_audit при выдаче файла', async () => {
    mocks.callRecordingFor.mockResolvedValueOnce({
      kind: 'file', storageKey: 'ab/cd/rec', mimeType: 'audio/mpeg', size: 1024,
    });
    const res = await requestRecording('77');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('audio/mpeg');
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(mocks.sendStoredFile).toHaveBeenCalledWith(expect.anything(), 'ab/cd/rec');
    expect(mocks.auditInfo).toHaveBeenCalledWith(
      { event: 'call_recording.played', userId: 42, accountId: 3, actionId: 77, ip: '198.51.100.12' },
      expect.any(String),
    );
    expect(mocks.recordAuthEvent).toHaveBeenCalledWith('call_recording_played', {
      login: 'operator',
      ip: '198.51.100.12',
      accountId: 3,
      userAgent: 'VitestBrowser/1.0',
      details: { userId: 42, actionId: 77 },
    });
  });

  it('отказ в доступе не пишет событие прослушивания и не отдаёт файл', async () => {
    mocks.callRecordingFor.mockResolvedValueOnce({ kind: 'forbidden' });
    const res = await requestRecording('77');
    expect(res.status).toBe(403);
    expect(mocks.auditInfo).not.toHaveBeenCalled();
    expect(mocks.recordAuthEvent).not.toHaveBeenCalled();
    expect(mocks.sendStoredFile).not.toHaveBeenCalled();
  });

  it('удалённая по сроку хранения запись отдаёт 409 со статусом expired и понятной причиной (#498)', async () => {
    mocks.callRecordingFor.mockResolvedValueOnce({ kind: 'unavailable', status: 'expired' });
    const res = await requestRecording('77');
    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      status: 'expired',
      error: 'Запись разговора удалена по истечении срока хранения',
    });
    expect(mocks.auditInfo).not.toHaveBeenCalled();
    expect(mocks.recordAuthEvent).not.toHaveBeenCalled();
    expect(mocks.sendStoredFile).not.toHaveBeenCalled();
  });
});
