import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NextFunction, Request, Response } from 'express';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  txCalls: 0,
  tgMe: vi.fn(),
  tgConnect: vi.fn(),
  tgDisconnect: vi.fn(),
  tgWebhookUrls: vi.fn(),
  maxMe: vi.fn(),
  maxConnect: vi.fn(),
  maxDisconnect: vi.fn(),
  maxWebhookUrls: vi.fn(),
  waMe: vi.fn(),
  waConnect: vi.fn(),
  waDisconnect: vi.fn(),
  waWebhookUrls: vi.fn(),
}));

vi.mock('../../db.js', () => ({
  pool: { query: mocks.query },
  tx: async <T>(fn: (client: { query: typeof mocks.query }) => Promise<T>): Promise<T> => {
    mocks.txCalls += 1;
    return fn({ query: mocks.query });
  },
  bypassQuery: vi.fn(),
  runWithAccount: async (_acc: number, fn: () => unknown) => fn(),
}));
vi.mock('../../permission-context.js', () => ({
  runWithActorPermissions: async (_uid: number, fn: () => unknown) => fn(),
  hasPermissionRole: () => false,
}));
vi.mock('../../metamodel.js', async (original) => ({
  ...(await original<object>()),
  accountId: async () => 1,
}));
vi.mock('../../security/crypto.js', () => ({
  encryptSecret: (s: string) => `enc:${s}`,
  decryptSecret: (s: string) => s.replace(/^enc:/, ''),
}));
vi.mock('./bot-api.js', () => ({
  BotApiError: class BotApiError extends Error {
    readonly status = 422;
  },
  botApi: {
    telegram: {
      me: mocks.tgMe,
      connect: mocks.tgConnect,
      disconnect: mocks.tgDisconnect,
      webhookUrls: mocks.tgWebhookUrls,
      send: vi.fn(),
    },
    max: {
      me: mocks.maxMe,
      connect: mocks.maxConnect,
      disconnect: mocks.maxDisconnect,
      webhookUrls: mocks.maxWebhookUrls,
      send: vi.fn(),
    },
    whatsapp: {
      me: mocks.waMe,
      connect: mocks.waConnect,
      disconnect: mocks.waDisconnect,
      webhookUrls: mocks.waWebhookUrls,
      send: vi.fn(),
    },
  },
}));

import { channelBotsRouter } from './routes.js';
import { changeToken } from './service.js';
import { externalIdOf, replaceToken, restoreTokenSnapshot, wazzupChannelIds } from './store.js';

interface BotRow {
  id: number;
  accountId: number;
  channel: 'telegram' | 'max' | 'whatsapp';
  externalId: string;
  username: string;
  title: string;
  tokenEnc: string;
  secretHash: string;
  teamId: number | null;
  projectId: number | null;
  assigneeIds: number[];
  greeting: string;
  isActive: boolean;
  connected: boolean;
  connectedAt: string | null;
  lastError: string;
}

function makeDb(
  initialBots: BotRow[],
  opts: { activeUsers?: number[]; projects?: number[]; teams?: number[]; failUpdateBot?: boolean } = {},
) {
  const bots = initialBots.map((b) => ({ ...b, assigneeIds: [...b.assigneeIds] }));
  const activeUsers = new Set(opts.activeUsers ?? [10, 11]);
  const projects = new Set(opts.projects ?? [100]);
  const teams = new Set(opts.teams ?? [1]);
  const sqlLog: string[] = [];

  const toPublic = (b: BotRow) => ({
    id: b.id,
    channel: b.channel,
    username: b.username,
    title: b.title,
    teamId: b.teamId,
    projectId: b.projectId,
    assigneeIds: [...b.assigneeIds],
    greeting: b.greeting,
    isActive: b.isActive,
    connected: b.connected,
    connectedAt: b.connectedAt,
    lastError: b.lastError,
  });

  mocks.query.mockImplementation(async (sql: string, params: unknown[] = []) => {
    sqlLog.push(sql);
    if (sql.includes('FROM teams WHERE id=$1')) {
      return { rows: teams.has(Number(params[0])) ? [{ ok: 1 }] : [], rowCount: teams.has(Number(params[0])) ? 1 : 0 };
    }
    if (sql.includes("ot.key='project'")) {
      return { rows: projects.has(Number(params[0])) ? [{ ok: 1 }] : [], rowCount: projects.has(Number(params[0])) ? 1 : 0 };
    }
    if (sql.includes("FROM users WHERE id = ANY($1::bigint[])")) {
      const ids = (params[0] as number[]) ?? [];
      const n = ids.filter((id) => activeUsers.has(id)).length;
      return { rows: [{ n }], rowCount: 1 };
    }
    if (sql.includes('SELECT channel, token_enc FROM channel_bots WHERE id=$1')) {
      const b = bots.find((x) => x.id === Number(params[0]));
      return { rows: b ? [{ channel: b.channel, token_enc: b.tokenEnc }] : [], rowCount: b ? 1 : 0 };
    }
    if (sql.includes('SELECT external_id FROM channel_bots WHERE id=$1 AND account_id=$2')) {
      const b = bots.find((x) => x.id === Number(params[0]) && x.accountId === Number(params[1]));
      return { rows: b ? [{ external_id: b.externalId }] : [], rowCount: b ? 1 : 0 };
    }
    if (sql.includes('SELECT token_enc, external_id, username, title FROM channel_bots WHERE id=$1 AND account_id=$2')) {
      const b = bots.find((x) => x.id === Number(params[0]) && x.accountId === Number(params[1]));
      return {
        rows: b ? [{ token_enc: b.tokenEnc, external_id: b.externalId, username: b.username, title: b.title }] : [],
        rowCount: b ? 1 : 0,
      };
    }
    if (sql.includes('SELECT secret_hash FROM channel_bots WHERE id=$1')) {
      const b = bots.find((x) => x.id === Number(params[0]));
      return { rows: b ? [{ secret_hash: b.secretHash }] : [], rowCount: b ? 1 : 0 };
    }
    if (sql.includes("SELECT id FROM channel_bots") && sql.includes('FOR UPDATE')) {
      const acc = Number(params[0]);
      const locked = bots.filter((b) => b.accountId === acc && b.channel === 'whatsapp').map((b) => ({ id: b.id }));
      return { rows: locked, rowCount: locked.length };
    }
    if (sql.includes('SELECT 1 FROM channel_bots') && sql.includes('id <> $1')) {
      const id = Number(params[0]);
      const ext = String(params[1]).trim();
      const newCh = (params[2] as string[]) ?? [];
      const acc = Number(params[3]);
      const hit = bots.some((b) =>
        b.id !== id && b.accountId === acc && b.channel === 'whatsapp'
        && (b.externalId.trim() === ext || wazzupChannelIds(b.externalId).some((c) => newCh.includes(c))),
      );
      return { rows: hit ? [{ ok: 1 }] : [], rowCount: hit ? 1 : 0 };
    }
    if (sql.includes('SET token_enc=$2, external_id=$3, username=$4, title=$5')) {
      const b = bots.find((x) => x.id === Number(params[0]) && x.accountId === Number(params[5]));
      if (!b) return { rows: [], rowCount: 0 };
      b.tokenEnc = String(params[1]);
      b.externalId = String(params[2]);
      b.username = String(params[3]);
      b.title = String(params[4]);
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes('UPDATE channel_bots SET external_id=$2, token_enc=$3')) {
      const b = bots.find((x) => x.id === Number(params[0]) && x.accountId === Number(params[5]) && x.channel === 'whatsapp');
      if (!b) return { rows: [], rowCount: 0 };
      b.externalId = String(params[1]);
      b.tokenEnc = String(params[2]);
      b.username = String(params[3]);
      b.title = String(params[4]);
      b.lastError = '';
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes('UPDATE channel_bots SET token_enc=$3') && sql.includes('WHERE id=$1 AND account_id=$6 AND external_id=$2')) {
      const b = bots.find((x) => x.id === Number(params[0]) && x.externalId === String(params[1]) && x.accountId === Number(params[5]));
      if (!b) return { rows: [], rowCount: 0 };
      b.tokenEnc = String(params[2]);
      b.username = String(params[3]);
      b.title = String(params[4]);
      b.lastError = '';
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes('UPDATE channel_bots SET secret_hash=$2') && sql.includes('AND secret_hash=$3')) {
      const b = bots.find((x) => x.id === Number(params[0]) && x.secretHash === String(params[2]));
      if (b) b.secretHash = String(params[1]);
      return { rows: [], rowCount: b ? 1 : 0 };
    }
    if (sql.includes('UPDATE channel_bots SET secret_hash=$2') && !sql.includes('AND secret_hash=$3')) {
      const b = bots.find((x) => x.id === Number(params[0]));
      if (b) b.secretHash = String(params[1]);
      return { rows: [], rowCount: b ? 1 : 0 };
    }
    if (sql.includes('UPDATE channel_bots SET connected_at=now()')) {
      const b = bots.find((x) => x.id === Number(params[0]));
      if (b) { b.connected = true; b.connectedAt = '2026-12-30T10:00:00.000Z'; b.lastError = ''; }
      return { rows: [], rowCount: b ? 1 : 0 };
    }
    if (sql.includes('UPDATE channel_bots SET last_error=$2')) {
      const b = bots.find((x) => x.id === Number(params[0]));
      if (b) b.lastError = String(params[1]);
      return { rows: [], rowCount: b ? 1 : 0 };
    }
    if (sql.includes('UPDATE channel_bots SET') && sql.includes('team_id')) {
      if (opts.failUpdateBot) throw new Error('DB update failed');
      const b = bots.find((x) => x.id === Number(params[0]));
      if (!b) return { rows: [], rowCount: 0 };
      if (params[1]) b.teamId = params[2] as number | null;
      if (params[3]) b.projectId = params[4] as number | null;
      if (params[5] != null) b.assigneeIds = [...(params[5] as number[])];
      if (params[6] != null) b.greeting = String(params[6]);
      if (params[7] != null) b.isActive = Boolean(params[7]);
      return { rows: [toPublic(b)], rowCount: 1 };
    }
    if (sql.includes('FROM channel_bots WHERE id=$1')) {
      const b = bots.find((x) => x.id === Number(params[0]));
      return { rows: b ? [toPublic(b)] : [], rowCount: b ? 1 : 0 };
    }
    throw new Error(`Unexpected SQL: ${sql.slice(0, 80)}`);
  });

  return Object.assign(bots, { sqlLog });
}

function patchBotRequest(id: number, body: Record<string, unknown>): Promise<{ status: number; body: unknown }> {
  return new Promise((resolve) => {
    let status = 200;
    const req = {
      method: 'PATCH',
      url: `/channel-bots/${id}`,
      originalUrl: `/api/channel-bots/${id}`,
      protocol: 'https',
      headers: { host: 'erp.example' },
      get: (name: string) => (name.toLowerCase() === 'host' ? 'erp.example' : undefined),
      body,
      auth: { userId: 1, accountId: 1, role: 'admin', isStaff: true },
    } as unknown as Request;
    const res = {
      status(code: number) { status = code; return this; },
      json(payload: unknown) { resolve({ status, body: payload }); return this; },
    } as unknown as Response;
    (channelBotsRouter as unknown as { handle(r: Request, s: Response, n: NextFunction): void }).handle(req, res, ((err?: unknown) => {
      if (err) {
        const e = err as Error & { status?: number };
        resolve({ status: e.status ?? 500, body: { error: e.message } });
      } else {
        resolve({ status: 404, body: {} });
      }
    }) as NextFunction);
  });
}

const VALID_TG_TOKEN = '123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const VALID_WA_TOKEN = 'wazzup_new_api_key_1234567890abcdef';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.txCalls = 0;
  mocks.tgMe.mockResolvedValue({ externalId: 'tg-1', username: 'support_bot', title: 'Поддержка' });
  mocks.tgWebhookUrls.mockResolvedValue([]);
  mocks.tgConnect.mockResolvedValue(undefined);
  mocks.waWebhookUrls.mockResolvedValue([]);
  mocks.waConnect.mockResolvedValue(undefined);
});

describe('#724 PATCH /channel-bots/:id validates routing before replacing token or reconnecting webhook', () => {
  it('returns 400 atomically when an assignee is blocked — token, secretHash and webhook remain untouched', async () => {
    const bots = makeDb([
      {
        id: 5,
        accountId: 1,
        channel: 'telegram',
        externalId: 'tg-1',
        username: 'support_bot',
        title: 'Поддержка',
        tokenEnc: 'enc:OLD_TOKEN',
        secretHash: 'old_secret_hash',
        teamId: 1,
        projectId: 100,
        assigneeIds: [99],
        greeting: 'Привет',
        isActive: true,
        connected: true,
        connectedAt: '2026-12-01T00:00:00.000Z',
        lastError: '',
      },
    ], { activeUsers: [10], projects: [100], teams: [1] });

    const res = await patchBotRequest(5, {
      token: VALID_TG_TOKEN,
      teamId: 1,
      projectId: 100,
      assigneeIds: [99], // blocked user!
      greeting: 'Новое приветствие',
    });

    expect(res.status).toBe(400);
    expect(mocks.tgMe).not.toHaveBeenCalled();
    expect(mocks.tgConnect).not.toHaveBeenCalled();
    expect(bots[0]!.tokenEnc).toBe('enc:OLD_TOKEN');
    expect(bots[0]!.secretHash).toBe('old_secret_hash');
    expect(bots[0]!.greeting).toBe('Привет');
  });

  it('returns 400 atomically when projectId was deleted — token and webhook remain untouched', async () => {
    const bots = makeDb([
      {
        id: 5,
        accountId: 1,
        channel: 'telegram',
        externalId: 'tg-1',
        username: 'support_bot',
        title: 'Поддержка',
        tokenEnc: 'enc:OLD_TOKEN',
        secretHash: 'old_secret_hash',
        teamId: 1,
        projectId: 777,
        assigneeIds: [10],
        greeting: 'Привет',
        isActive: true,
        connected: true,
        connectedAt: '2026-12-01T00:00:00.000Z',
        lastError: '',
      },
    ], { activeUsers: [10], projects: [100], teams: [1] });

    const res = await patchBotRequest(5, {
      token: VALID_TG_TOKEN,
      projectId: 777, // deleted project!
    });

    expect(res.status).toBe(400);
    expect(mocks.tgMe).not.toHaveBeenCalled();
    expect(mocks.tgConnect).not.toHaveBeenCalled();
    expect(bots[0]!.tokenEnc).toBe('enc:OLD_TOKEN');
    expect(bots[0]!.secretHash).toBe('old_secret_hash');
  });

  it('changeToken rejects non-HTTPS baseUrl for a connected bot before writing the new token', async () => {
    const bots = makeDb([
      {
        id: 5,
        accountId: 1,
        channel: 'telegram',
        externalId: 'tg-1',
        username: 'support_bot',
        title: 'Поддержка',
        tokenEnc: 'enc:OLD_TOKEN',
        secretHash: 'old_secret_hash',
        teamId: 1,
        projectId: 100,
        assigneeIds: [],
        greeting: '',
        isActive: true,
        connected: true,
        connectedAt: '2026-12-01T00:00:00.000Z',
        lastError: '',
      },
    ]);

    await expect(changeToken(5, VALID_TG_TOKEN, 'http://insecure.local')).rejects.toMatchObject({ status: 400 });
    expect(mocks.tgMe).not.toHaveBeenCalled();
    expect(bots[0]!.tokenEnc).toBe('enc:OLD_TOKEN');
  });

  it('succeeds when both routing and token are valid', async () => {
    const bots = makeDb([
      {
        id: 5,
        accountId: 1,
        channel: 'telegram',
        externalId: 'tg-1',
        username: 'support_bot',
        title: 'Поддержка',
        tokenEnc: 'enc:OLD_TOKEN',
        secretHash: 'old_secret_hash',
        teamId: 1,
        projectId: 100,
        assigneeIds: [10],
        greeting: 'Привет',
        isActive: true,
        connected: true,
        connectedAt: '2026-12-01T00:00:00.000Z',
        lastError: '',
      },
    ], { activeUsers: [10, 11], projects: [100], teams: [1] });

    const res = await patchBotRequest(5, {
      token: VALID_TG_TOKEN,
      assigneeIds: [10, 11],
      greeting: 'Обновлено',
    });

    expect(res.status).toBe(200);
    expect(bots[0]!.tokenEnc).toBe(`enc:${VALID_TG_TOKEN}`);
    expect(bots[0]!.greeting).toBe('Обновлено');
    expect(bots[0]!.assigneeIds).toEqual([10, 11]);
    expect(mocks.tgConnect).toHaveBeenCalledOnce();
  });
});

describe('#723 Wazzup API key replacement when WhatsApp channel list changed', () => {
  const baseWaBot = (overrides: Partial<BotRow> = {}): BotRow => ({
    id: 9,
    accountId: 1,
    channel: 'whatsapp',
    externalId: 'ch-a',
    username: '79990000001',
    title: 'WhatsApp 79990000001',
    tokenEnc: 'enc:OLD_WA_KEY',
    secretHash: 'wa_secret_hash',
    teamId: null,
    projectId: null,
    assigneeIds: [],
    greeting: '',
    isActive: true,
    connected: true,
    connectedAt: '2026-12-01T00:00:00.000Z',
    lastError: '',
    ...overrides,
  });

  it('allows replacing API key when a second WhatsApp number is added (ch-a -> ch-a,ch-b)', async () => {
    const bots = makeDb([baseWaBot()]);
    mocks.waMe.mockResolvedValue({
      externalId: 'ch-a,ch-b',
      username: '79990000001, 79990000002',
      title: 'WhatsApp 79990000001, 79990000002',
    });

    const updated = await changeToken(9, VALID_WA_TOKEN, 'https://erp.example');

    expect(updated).toMatchObject({
      id: 9,
      username: '79990000001, 79990000002',
      title: 'WhatsApp 79990000001, 79990000002',
      connected: true,
    });
    expect(bots[0]!.externalId).toBe('ch-a,ch-b');
    expect(bots[0]!.tokenEnc).toBe(`enc:${VALID_WA_TOKEN}`);
    expect(mocks.waConnect).toHaveBeenCalledOnce();
  });

  it('allows replacing API key when one of the WhatsApp numbers is removed (ch-a,ch-b -> ch-a)', async () => {
    const bots = makeDb([baseWaBot({ externalId: 'ch-a,ch-b', username: '79990000001, 79990000002', title: 'WhatsApp 79990000001, 79990000002' })]);
    mocks.waMe.mockResolvedValue({
      externalId: 'ch-a',
      username: '79990000001',
      title: 'WhatsApp 79990000001',
    });

    const updated = await changeToken(9, VALID_WA_TOKEN, 'https://erp.example');

    expect(updated.id).toBe(9);
    expect(bots[0]!.externalId).toBe('ch-a');
    expect(bots[0]!.tokenEnc).toBe(`enc:${VALID_WA_TOKEN}`);
  });

  it('allows replacing API key when the only number was replaced in the same Wazzup account (webhook points to ours)', async () => {
    const bots = makeDb([baseWaBot({ externalId: 'ch-a' })]);
    mocks.waMe.mockResolvedValue({
      externalId: 'ch-b',
      username: '79990000002',
      title: 'WhatsApp 79990000002',
    });
    mocks.waWebhookUrls.mockResolvedValue(['https://erp.example/api/inbound/bot/9?secret=old']);

    const updated = await changeToken(9, VALID_WA_TOKEN, 'https://erp.example');

    expect(updated.id).toBe(9);
    expect(bots[0]!.externalId).toBe('ch-b');
    expect(bots[0]!.tokenEnc).toBe(`enc:${VALID_WA_TOKEN}`);
  });

  it('rejects with 409 when new Wazzup key overlaps channels of another WhatsApp bot in the same account', async () => {
    const bots = makeDb([
      baseWaBot({ id: 9, externalId: 'ch-a' }),
      baseWaBot({ id: 10, externalId: 'ch-b,ch-c', username: '79990000002, 79990000003', title: 'WhatsApp 2' }),
    ]);
    mocks.waMe.mockResolvedValue({
      externalId: 'ch-a,ch-b',
      username: '79990000001, 79990000002',
      title: 'WhatsApp 79990000001, 79990000002',
    });

    await expect(changeToken(9, VALID_WA_TOKEN, 'https://erp.example')).rejects.toMatchObject({ status: 409 });
    expect(bots[0]!.tokenEnc).toBe('enc:OLD_WA_KEY');
    expect(bots[0]!.externalId).toBe('ch-a');
    expect(mocks.waConnect).not.toHaveBeenCalled();
  });

  it('rejects with 409 when channels are disjoint and the key belongs to a foreign system webhook', async () => {
    const bots = makeDb([baseWaBot({ id: 9, externalId: 'ch-a' })]);
    mocks.waMe.mockResolvedValue({
      externalId: 'ch-foreign',
      username: '79990000099',
      title: 'WhatsApp 79990000099',
    });
    mocks.waWebhookUrls.mockResolvedValue(['https://other-crm.example/wazzup/hook']);

    await expect(changeToken(9, VALID_WA_TOKEN, 'https://erp.example')).rejects.toMatchObject({ status: 409 });
    expect(bots[0]!.tokenEnc).toBe('enc:OLD_WA_KEY');
    expect(mocks.waConnect).not.toHaveBeenCalled();
  });

  it('keeps strict external_id check for Telegram and MAX bots (409 on different bot token)', async () => {
    makeDb([
      {
        id: 5,
        accountId: 1,
        channel: 'telegram',
        externalId: 'tg-1',
        username: 'support_bot',
        title: 'Поддержка',
        tokenEnc: 'enc:OLD_TOKEN',
        secretHash: 'old_hash',
        teamId: null,
        projectId: null,
        assigneeIds: [],
        greeting: '',
        isActive: true,
        connected: false,
        connectedAt: null,
        lastError: '',
      },
    ]);
    mocks.tgMe.mockResolvedValue({ externalId: 'tg-OTHER', username: 'other_bot', title: 'Другой' });

    await expect(changeToken(5, VALID_TG_TOKEN, 'https://erp.example')).rejects.toMatchObject({ status: 409 });
    expect(await replaceToken(5, VALID_TG_TOKEN, { externalId: 'tg-OTHER', username: 'other_bot', title: 'Другой' })).toBe(false);
  });

  it('rejects with 409 when Wazzup webhook points to a foreign system EVEN IF channelIds overlap (Sec HIGH-5)', async () => {
    const bots = makeDb([baseWaBot({ id: 9, externalId: 'ch-a' })]);
    mocks.waMe.mockResolvedValue({
      externalId: 'ch-a,ch-b',
      username: '79990000001, 79990000002',
      title: 'WhatsApp 79990000001, 79990000002',
    });
    mocks.waWebhookUrls.mockResolvedValue(['https://other-crm.example/wazzup/hook']);

    await expect(changeToken(9, VALID_WA_TOKEN, 'https://erp.example')).rejects.toMatchObject({ status: 409 });
    expect(bots[0]!.tokenEnc).toBe('enc:OLD_WA_KEY');
    expect(bots[0]!.externalId).toBe('ch-a');
    expect(mocks.waConnect).not.toHaveBeenCalled();
  });

  it('runs WhatsApp overlap check and update inside tx with FOR UPDATE and regexp_split_to_array, scoped by account_id', async () => {
    const bots = makeDb([
      baseWaBot({ id: 9, accountId: 1, externalId: 'ch-a' }),
      baseWaBot({ id: 10, accountId: 1, externalId: ' ch-b , ch-c ' }),
      baseWaBot({ id: 11, accountId: 2, externalId: 'ch-other-acc' }),
    ]);

    expect(await externalIdOf(11)).toBe('');
    expect(await externalIdOf(9)).toBe('ch-a');
    expect(await replaceToken(11, VALID_WA_TOKEN, { externalId: 'ch-other-acc', username: 'u', title: 't' })).toBe(false);

    // Overlap with whitespace-padded stored external_id is caught inside tx + FOR UPDATE
    expect(
      await replaceToken(9, VALID_WA_TOKEN, { externalId: 'ch-a,ch-b', username: 'u', title: 't' }, { allowExternalIdUpdate: true }),
    ).toBe(false);
    expect(mocks.txCalls).toBe(1);
    expect(bots.sqlLog.some((s) => s.includes('FOR UPDATE'))).toBe(true);
    expect(bots.sqlLog.some((s) => s.includes('regexp_split_to_array(btrim(external_id)'))).toBe(true);
  });

  it('rolls back token_enc, external_id, username, title when reconnect fails during changeToken', async () => {
    const bots = makeDb([baseWaBot({ id: 9, externalId: 'ch-a', username: '79990000001', title: 'WhatsApp 79990000001' })]);
    mocks.waMe.mockResolvedValue({
      externalId: 'ch-a,ch-b',
      username: '79990000001, 79990000002',
      title: 'WhatsApp 79990000001, 79990000002',
    });
    mocks.waConnect.mockRejectedValueOnce(new Error('Wazzup unavailable'));

    await expect(changeToken(9, VALID_WA_TOKEN, 'https://erp.example')).rejects.toThrow('Wazzup unavailable');
    expect(bots[0]!.tokenEnc).toBe('enc:OLD_WA_KEY');
    expect(bots[0]!.externalId).toBe('ch-a');
    expect(bots[0]!.username).toBe('79990000001');
    expect(bots[0]!.title).toBe('WhatsApp 79990000001');
    expect(bots[0]!.secretHash).toBe('wa_secret_hash');
  });

  it('rejects concurrent changeToken calls on the same bot with 409 via exclusive lock', async () => {
    makeDb([baseWaBot({ id: 9, externalId: 'ch-a' })]);
    let releaseMe!: () => void;
    mocks.waMe.mockImplementationOnce(
      () => new Promise((resolve) => {
        releaseMe = () => resolve({ externalId: 'ch-a', username: '79990000001', title: 'WhatsApp 79990000001' });
      }),
    );

    const first = changeToken(9, VALID_WA_TOKEN, 'https://erp.example');
    await Promise.resolve();
    await expect(changeToken(9, VALID_WA_TOKEN, 'https://erp.example')).rejects.toMatchObject({ status: 409 });
    releaseMe();
    await expect(first).resolves.toMatchObject({ id: 9 });
  });

  it('PATCH /channel-bots/:id rolls back token snapshot when updateBot fails after changeToken succeeded', async () => {
    const bots = makeDb(
      [baseWaBot({ id: 9, externalId: 'ch-a', username: '79990000001', title: 'WhatsApp 79990000001', connected: false, connectedAt: null })],
      { activeUsers: [10], projects: [100], teams: [1], failUpdateBot: true },
    );
    mocks.waMe.mockResolvedValue({
      externalId: 'ch-a,ch-b',
      username: '79990000001, 79990000002',
      title: 'WhatsApp 79990000001, 79990000002',
    });

    const res = await patchBotRequest(9, { token: VALID_WA_TOKEN, greeting: 'Новое приветствие' });
    expect(res.status).toBe(500);
    expect(bots[0]!.tokenEnc).toBe('enc:OLD_WA_KEY');
    expect(bots[0]!.externalId).toBe('ch-a');
    expect(bots[0]!.username).toBe('79990000001');
    expect(bots[0]!.title).toBe('WhatsApp 79990000001');
  });

  it('restoreTokenSnapshot restores all 4 snapshot fields scoped to account_id', async () => {
    const bots = makeDb([baseWaBot({ id: 9, externalId: 'ch-new', tokenEnc: 'enc:NEW', username: 'new', title: 'New' })]);
    await restoreTokenSnapshot(9, { tokenEnc: 'enc:OLD', externalId: 'ch-old', username: 'old', title: 'Old' });
    expect(bots[0]).toMatchObject({ tokenEnc: 'enc:OLD', externalId: 'ch-old', username: 'old', title: 'Old' });
  });
});
