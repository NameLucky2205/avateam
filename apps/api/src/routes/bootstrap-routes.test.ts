import type { Server } from 'node:http';
import express, { type ErrorRequestHandler } from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Role } from '../auth/sessions.js';

const state = vi.hoisted(() => ({
  auth: {
    sessionId: 1,
    accountId: 1,
    userId: 10,
    login: 'dev1',
    name: 'Dev One',
    role: 'member' as Role,
    isStaff: true,
    permissionRoleId: 5 as number | null,
    permissionRoleKey: 'dev-role' as string | null,
    permissionRoleName: 'Разработчик' as string | null,
    locale: null as 'ru' | 'en' | null,
  },
  hasPermRole: false,
  viewableIds: [1, 8] as number[],
  canViewIds: new Set<number>([1, 8]),
  canDeleteIds: new Set<number>(),
  transitionRows: [] as Array<{
    id: number;
    fromStatusKey: string | null;
    toStatusKey: string;
    requireComment: boolean;
    allowedRoles: string[] | null;
  }>,
}));

const ALL_TYPES = [
  { id: 1, key: 'task', name: 'Задача', base: 'task', icon: null },
  { id: 4, key: 'deal', name: 'Сделка', base: 'task', icon: null },
  { id: 5, key: 'contract', name: 'Договор', base: 'task', icon: null },
  { id: 8, key: 'project', name: 'Проект', base: 'project', icon: null },
  { id: 10, key: 'ticket', name: 'Обращение', base: 'task', icon: 'LifeBuoy' },
];

vi.mock('../metamodel.js', () => ({
  accountId: vi.fn(async () => 1),
  accountTimezone: vi.fn(async () => 'UTC'),
  listObjectTypes: vi.fn(async () => ALL_TYPES),
  getObjectTypeByKey: vi.fn(async (key: string) => {
    const found = ALL_TYPES.find((t) => t.key === key);
    if (!found) return null;
    if (found.key === 'ticket') {
      return {
        ...found,
        status_set_id: 15,
        statuses: [
          { id: 1, key: 'new', name: 'Новое', color: '#3b82f6', active: true, is_initial: true, position: 0, time_limit_minutes: null, wip_limit: null },
          { id: 2, key: 'waiting', name: 'Ждёт клиента', color: '#f59e0b', active: true, is_initial: false, position: 1, time_limit_minutes: null, wip_limit: null },
        ],
        fields: [
          {
            id: 1,
            key: 'support_line',
            name: 'Линия поддержки',
            type: 'list',
            set_name: 'Обращение',
            position: 0,
            options: {
              values: ['l1', 'l2'],
              options: [
                { value: 'l1', label: '1-я линия' },
                { value: 'l2', label: '2-я линия' },
              ],
            },
          },
          {
            id: 2,
            key: 'payment_days',
            name: 'Срок оплаты счёта, рабочих дней',
            type: 'number',
            set_name: 'Общий',
            position: 1,
            options: { placeholder: '5 — по умолчанию' },
          },
          {
            id: 3,
            key: 'custom_field',
            name: 'Кастомное поле',
            type: 'string',
            set_name: 'Общий',
            position: 2,
            options: {},
          },
        ],
      };
    }
    return { ...found, status_set_id: found.key === 'task' ? 11 : null, fields: [], statuses: [] };
  }),
}));

vi.mock('../permissions.js', () => ({
  viewableObjectTypeIds: vi.fn(async () => state.viewableIds),
  can: vi.fn(async (otId: number, _role: Role, action: string) => {
    if (action === 'view') return state.canViewIds.has(otId);
    if (action === 'delete') return state.canDeleteIds.has(otId);
    return false;
  }),
  hiddenFieldKeys: vi.fn(async () => new Set<string>()),
  withoutHiddenFields: <T>(ot: T) => ot,
}));

vi.mock('../permission-context.js', () => ({
  hasPermissionRole: vi.fn(() => state.hasPermRole),
}));

vi.mock('../teams.js', () => ({
  listTeams: vi.fn(async () => [{ id: 1, name: 'Основная команда' }]),
}));

vi.mock('../views.js', () => ({
  listViews: vi.fn(async (_uid: number, typeKey: string) => [{ id: 100, name: `Фильтр ${typeKey}` }]),
}));

vi.mock('../sections.js', () => ({
  sectionsOfUser: vi.fn(async () => ['dev', 'tasks']),
  sectionsOfUserAtLogin: vi.fn(async () => ['dev', 'tasks']),
}));

vi.mock('../finance/config.js', () => ({
  canSeeFinance: vi.fn(() => false),
}));

vi.mock('../db.js', async (orig) => {
  const actual = await orig<typeof import('../db.js')>();
  return {
    ...actual,
    pool: {
      ...actual.pool,
      query: vi.fn(async (sql: string) => {
        if (sql.includes('FROM status_transitions')) {
          return { rows: state.transitionRows, rowCount: state.transitionRows.length };
        }
        return { rows: [], rowCount: 0 };
      }),
    },
    runWithAccount: <T>(_acc: number, fn: () => T) => fn(),
  };
});

const { clientLocaleMiddleware } = await import('../client-locale.js');
const { bootstrapRouter } = await import('./bootstrap-routes.js');
const { authRouter } = await import('../auth/routes.js');

let server: Server;
let base: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.auth = { ...state.auth };
    next();
  });
  app.use(clientLocaleMiddleware);
  app.use('/api', bootstrapRouter);
  app.use('/api', authRouter);
  const errors: ErrorRequestHandler = (err, _req, res, _next) => {
    res.status(err.status ?? 500).json({ error: err.message });
  };
  app.use(errors);
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('no port');
  base = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  state.auth = {
    sessionId: 1,
    accountId: 1,
    userId: 10,
    login: 'dev1',
    name: 'Dev One',
    role: 'member',
    isStaff: true,
    permissionRoleId: 5,
    permissionRoleKey: 'dev-role',
    permissionRoleName: 'Разработчик',
    locale: null,
  };
  state.hasPermRole = true;
  state.viewableIds = [1, 8];
  state.canViewIds = new Set([1, 8]);
  state.canDeleteIds = new Set();
  state.transitionRows = [];
});

async function getJson(path: string, headers?: Record<string, string>) {
  const r = await fetch(`${base}${path}`, headers ? { headers } : undefined);
  return { status: r.status, body: await r.json() };
}

describe('RBAC filtering on /api/bootstrap, /api/object-types and /api/auth/me', () => {
  it('GET /api/bootstrap hides forbidden object types from restricted user', async () => {
    const res = await getJson('/api/bootstrap?type=task');
    expect(res.status).toBe(200);
    expect(res.body.objectTypes.map((t: { key: string }) => t.key)).toEqual(['task', 'project']);
    expect(res.body.views).toHaveLength(1);
  });

  it('GET /api/bootstrap does not leak views for forbidden ?type=', async () => {
    const res = await getJson('/api/bootstrap?type=deal');
    expect(res.status).toBe(200);
    expect(res.body.objectTypes.map((t: { key: string }) => t.key)).toEqual(['task', 'project']);
    expect(res.body.views).toEqual([]);
  });

  it('GET /api/object-types filters by viewableObjectTypeIds by default', async () => {
    const res = await getJson('/api/object-types');
    expect(res.status).toBe(200);
    expect(res.body.map((t: { key: string }) => t.key)).toEqual(['task', 'project']);
  });

  it('GET /api/object-types?includeAll=1 allows unrestricted owner/admin but blocks member and restricted admin', async () => {
    // member with includeAll=1 still filtered
    expect((await getJson('/api/object-types?includeAll=1')).body.map((t: { key: string }) => t.key))
      .toEqual(['task', 'project']);

    // restricted admin (hasPermissionRole() === true) still filtered
    state.auth.role = 'admin';
    state.hasPermRole = true;
    expect((await getJson('/api/object-types?includeAll=1')).body.map((t: { key: string }) => t.key))
      .toEqual(['task', 'project']);

    // unrestricted admin gets all types
    state.hasPermRole = false;
    expect((await getJson('/api/object-types?includeAll=1')).body.map((t: { key: string }) => t.key))
      .toEqual(['task', 'deal', 'contract', 'project', 'ticket']);

    // owner gets all types
    state.auth.role = 'owner';
    expect((await getJson('/api/object-types?includeAll=1')).body.map((t: { key: string }) => t.key))
      .toEqual(['task', 'deal', 'contract', 'project', 'ticket']);
  });

  it('GET /api/object-types/:key returns 403 for forbidden type unless unrestricted owner/admin passes ?includeAll=1', async () => {
    expect((await getJson('/api/object-types/deal')).status).toBe(403);
    expect((await getJson('/api/object-types/deal?includeAll=1')).status).toBe(403);
    expect((await getJson('/api/object-types/task')).status).toBe(200);

    // restricted admin still gets 403 even with includeAll=1
    state.auth.role = 'admin';
    state.hasPermRole = true;
    expect((await getJson('/api/object-types/deal?includeAll=1')).status).toBe(403);

    // unrestricted admin with includeAll=1 gets 200
    state.hasPermRole = false;
    const ok = await getJson('/api/object-types/deal?includeAll=1');
    expect(ok.status).toBe(200);
    expect(ok.body.key).toBe('deal');
  });

  it('GET /api/auth/me exposes accountId, permissionRoleId, permissionRoleKey and permissionRoleName', async () => {
    const res = await getJson('/api/auth/me');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      id: 10,
      accountId: 1,
      role: 'member',
      permissionRoleId: 5,
      permissionRoleKey: 'dev-role',
      permissionRoleName: 'Разработчик',
    });
  });

  it('GET /api/object-types/:key/transitions is readable by non-admin with role-tagged allowed flag', async () => {
    state.transitionRows = [
      { id: 1, fromStatusKey: 'new', toStatusKey: 'in_progress', requireComment: false, allowedRoles: null },
      { id: 2, fromStatusKey: 'done', toStatusKey: 'in_progress', requireComment: true, allowedRoles: ['owner', 'admin'] },
    ];
    // member can read viewable type 'task'
    const memberRes = await getJson('/api/object-types/task/transitions');
    expect(memberRes.status).toBe(200);
    expect(memberRes.body).toEqual({
      hasGraph: true,
      transitions: [
        { id: 1, fromStatusKey: 'new', toStatusKey: 'in_progress', requireComment: false, allowedRoles: null, allowed: true },
        { id: 2, fromStatusKey: 'done', toStatusKey: 'in_progress', requireComment: true, allowedRoles: ['owner', 'admin'], allowed: false },
      ],
    });

    // forbidden type returns 403, unknown type returns 404
    expect((await getJson('/api/object-types/deal/transitions')).status).toBe(403);
    expect((await getJson('/api/object-types/unknown/transitions')).status).toBe(404);

    // type without status set returns empty graph
    const noSet = await getJson('/api/object-types/project/transitions');
    expect(noSet.status).toBe(200);
    expect(noSet.body).toEqual({ hasGraph: false, transitions: [] });

    // admin gets allowed=true on admin-restricted transition
    state.auth.role = 'admin';
    const adminRes = await getJson('/api/object-types/task/transitions');
    expect(adminRes.status).toBe(200);
    expect(adminRes.body.transitions[1].allowed).toBe(true);
  });

  it('localizes bootstrap, object-types, metamodel details, teams, and /auth/me for en requests while keeping ?includeAll=1 raw', async () => {
    state.viewableIds = [1, 8, 10];
    state.canViewIds = new Set([1, 8, 10]);

    const bootEn = await getJson('/api/bootstrap?type=task', { 'X-Locale': 'en' });
    expect(bootEn.status).toBe(200);
    expect(bootEn.body.objectTypes.map((t: { name: string }) => t.name)).toEqual(['Task', 'Project', 'Ticket']);
    expect(bootEn.body.teams[0].name).toBe('Main Team');

    const listEn = await getJson('/api/object-types', { 'X-Locale': 'en' });
    expect(listEn.body.map((t: { name: string }) => t.name)).toEqual(['Task', 'Project', 'Ticket']);

    const ticketEn = await getJson('/api/object-types/ticket', { 'X-Locale': 'en' });
    expect(ticketEn.status).toBe(200);
    expect(ticketEn.body.name).toBe('Ticket');
    expect(ticketEn.body.statuses.map((s: { name: string }) => s.name)).toEqual(['New', 'Waiting on Customer']);
    expect(ticketEn.body.fields[0]).toMatchObject({
      name: 'Support Tier',
      set_name: 'Ticket',
      options: {
        values: ['l1', 'l2'],
        options: [
          { value: 'l1', label: 'Tier 1' },
          { value: 'l2', label: 'Tier 2' },
        ],
      },
    });
    expect(ticketEn.body.fields[1]).toMatchObject({
      set_name: 'General',
      options: { placeholder: '5 — default' },
    });
    // Customized user field names remain untouched
    expect(ticketEn.body.fields[2].name).toBe('Кастомное поле');

    // CRITICAL: admin constructor (?includeAll=1) must receive raw DB names untouched even under X-Locale: en
    state.auth.role = 'owner';
    state.hasPermRole = false;
    const rawList = await getJson('/api/object-types?includeAll=1', { 'X-Locale': 'en' });
    expect(rawList.body.map((t: { name: string }) => t.name)).toEqual(['Задача', 'Сделка', 'Договор', 'Проект', 'Обращение']);

    const rawDetail = await getJson('/api/object-types/ticket?includeAll=1', { 'X-Locale': 'en' });
    expect(rawDetail.body.name).toBe('Обращение');
    expect(rawDetail.body.statuses.map((s: { name: string }) => s.name)).toEqual(['Новое', 'Ждёт клиента']);
    expect(rawDetail.body.fields[0].name).toBe('Линия поддержки');
    expect(rawDetail.body.fields[0].set_name).toBe('Обращение');
    expect(rawDetail.body.fields[0].options.options[0].label).toBe('1-я линия');
    expect(rawDetail.body.fields[1].options.placeholder).toBe('5 — по умолчанию');

    // /api/auth/me exposes localized permissionRoleName, locale, defaultLocale, defaultCurrency
    state.auth.locale = 'en';
    const meEn = await getJson('/api/auth/me');
    expect(meEn.status).toBe(200);
    expect(meEn.body).toMatchObject({
      permissionRoleName: 'Developer',
      locale: 'en',
      defaultLocale: 'ru',
      defaultCurrency: 'RUB',
    });
  });
});
