import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import { zodMessage } from '../zod-message.js';
import {
  ADMIN_FIELD_PERMISSIONS_MAX,
  ADMIN_ROLE_PERMISSIONS_MAX,
  ADMIN_USER_SECTIONS_MAX,
  BOARD_ARCHIVE_IDS_MAX,
  BOARD_COLUMN_IDS_MAX,
  BOARD_QUICK_CARD_ASSIGNEE_IDS_MAX,
  CALENDAR_INVITE_EMAILS_MAX,
  CALENDAR_INVITE_USER_IDS_MAX,
  COMMENT_ATTACHMENT_IDS_MAX,
  DADATA_APPLY_FIELDS_MAX,
  EXTERNAL_ARRAY_ISSUE_CAP,
  INBOUND_EMAIL_RECIPIENTS_MAX,
  MAIL_BATCH_IDS_MAX,
  MAIL_CATEGORY_IDS_MAX,
  MAIL_CONVERT_ASSIGNEE_IDS_MAX,
  MAIL_RECORD_ATTACHMENT_IDS_MAX,
  MEETING_PARTICIPANT_IDS_MAX,
  NOTIFICATION_MUTED_TYPES_MAX,
  NOTIFICATION_READ_IDS_MAX,
  PLANNER_ASSIGNEE_IDS_MAX,
  RECORD_EXPORT_IDS_MAX,
  adminUserSectionsSchema,
  assertExternalArrayLength,
  boardArchiveIdsSchema,
  boardColumnIdsSchema,
  boardQuickCardAssigneeIdsSchema,
  boundedArray,
  calendarInviteEmailsSchema,
  calendarInviteUserIdsSchema,
  commentAttachmentIdsSchema,
  dadataApplyFieldsSchema,
  fieldPermissionsSchema,
  inboundEmailToSchema,
  mailBatchIdsSchema,
  mailCategoryIdsSchema,
  mailConvertAssigneeIdsSchema,
  mailRecordAttachmentIdsSchema,
  meetingParticipantIdsSchema,
  notificationsReadSchema,
  plannerAssigneeIdsSchema,
  recordExportIdsSchema,
  rolePermissionsSchema,
  rolePermissionsWithScopeSchema,
} from './bounded-array.js';

const require = createRequire(import.meta.url);
const here = dirname(fileURLToPath(import.meta.url));
const apiRoot = join(here, '../..');

/** Массив, у которого чтение индекса считается. Длина читается, элементы — нет. */
function unreadItems(length: number): { values: unknown[]; reads: () => number } {
  let reads = 0;
  const values = new Proxy(Array.from({ length }, () => null), {
    get(target, prop, receiver) {
      if (typeof prop === 'string' && /^\d+$/.test(prop)) reads += 1;
      return Reflect.get(target, prop, receiver);
    },
  });
  return { values, reads: () => reads };
}

function issuesOf(result: { success: true } | { success: false; error: z.ZodError }): z.ZodIssue[] {
  if (result.success) throw new Error('expected failure');
  return result.error.issues;
}

describe('boundedArray', () => {
  it('сохраняет разные input/output у transform', () => {
    const schema = boundedArray(z.string().transform(Number), 2);
    const input: z.input<typeof schema> = ['7'];
    expectTypeOf<z.input<typeof schema>>().toEqualTypeOf<string[]>();
    expectTypeOf<z.output<typeof schema>>().toEqualTypeOf<number[]>();
    expect(schema.parse(input)).toEqual([7]);
  });

  it('сохраняет optional input и обязательный output default-поля', () => {
    const schema = boundedArray(z.object({ title: z.string().default('Default') }), 2);
    const input: z.input<typeof schema> = [{}];
    expectTypeOf<z.input<typeof schema>>().toEqualTypeOf<Array<{ title?: string | undefined }>>();
    expectTypeOf<z.output<typeof schema>>().toEqualTypeOf<Array<{ title: string }>>();
    expect(schema.parse(input)).toEqual([{ title: 'Default' }]);
  });

  it('принимает границу и отвергает max+1 до разбора элементов', () => {
    let parsed = 0;
    const item = z.number().transform((value) => {
      parsed += 1;
      return value;
    });
    const schema = boundedArray(item, 2);
    expect(schema.parse([10, 20])).toEqual([10, 20]);
    expect(parsed).toBe(2);

    parsed = 0;
    const overflow = schema.safeParse([1, 2, 3]);
    const issues = issuesOf(overflow);
    expect(issues).toHaveLength(1);
    expect(issues[0]?.code).toBe('too_big');
    expect(issues[0]?.message).toBe('не больше 2');
    expect(parsed).toBe(0);
  });

  it('невалидные элементы внутри предела дают мало issues и не идут дальше порога', () => {
    let parsed = 0;
    const item = z.any().superRefine((_value, ctx) => {
      parsed += 1;
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'bad' });
    });
    const result = boundedArray(item, 50, { maxIssues: 2 }).safeParse(['a', 'b', 'c', 'd', 'e']);
    const issues = issuesOf(result);
    expect(parsed).toBe(2);
    expect(issues.length).toBeLessThanOrEqual(3);
    expect(issues.some((issue) => issue.message.includes('первые 2'))).toBe(true);
  });

  it('короче min не разбирает элементы', () => {
    let parsed = 0;
    const item = z.number().transform((value) => {
      parsed += 1;
      return value;
    });
    const issues = issuesOf(boundedArray(item, 10, { min: 2 }).safeParse([1]));
    expect(issues).toHaveLength(1);
    expect(issues[0]?.code).toBe('too_small');
    expect(parsed).toBe(0);
  });

  it('не-массив — один issue', () => {
    const issues = issuesOf(boundedArray(z.number(), 5).safeParse({ length: 999999 }));
    expect(issues).toHaveLength(1);
    expect(issues[0]?.code).toBe('invalid_type');
  });

  it('Zod 4 .max() внутри предела сам продолжает копить все issues элементов', () => {
    const version = require('zod/package.json').version as string;
    expect(version.startsWith('4.')).toBe(true);
    const naive = z.array(z.number().int().positive()).max(1000);
    const result = naive.safeParse(Array(1000).fill(null));
    const issues = issuesOf(result);
    expect(issues.length).toBeGreaterThan(100);
  });
});

describe('assertExternalArrayLength', () => {
  it('не читает элементы и не подменяет отказ для не-массива', () => {
    expect(() => assertExternalArrayLength(undefined, 2, 'mutedTypes')).not.toThrow();
    expect(() => assertExternalArrayLength('x', 2, 'mutedTypes')).not.toThrow();
    let reads = 0;
    const values = new Proxy([1, 2, 3], {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && /^\d+$/.test(prop)) reads += 1;
        return Reflect.get(target, prop, receiver);
      },
    });
    expect(() => assertExternalArrayLength(values, 2, 'mutedTypes')).toThrow(/mutedTypes: не больше 2/);
    try {
      assertExternalArrayLength(values, 2, 'mutedTypes');
    } catch (err) {
      expect((err as { status?: number }).status).toBe(400);
    }
    expect(reads).toBe(0);
    expect(() => assertExternalArrayLength([1, 2], 2, 'mutedTypes')).not.toThrow();
  });
});

describe('композиция с последующим refine', () => {
  it.each([
    ['type', null], ['min', []], ['max', [1, 2, 3]], ['item', [null]],
  ])('%s: отказ массива не запускает refine с z.NEVER', (_kind, value) => {
    let refined = 0;
    const schema = boundedArray(z.number().int().positive(), 2, { min: 1 }).refine((ids) => {
      refined += 1;
      return new Set(ids).size === ids.length;
    });
    let result: ReturnType<typeof schema.safeParse> | undefined;
    expect(() => { result = schema.safeParse(value); }).not.toThrow();
    expect(result?.success).toBe(false);
    expect(refined).toBe(0);
  });

  it('лимит поэлементных issues тоже останавливает последующий refine', () => {
    let refined = 0;
    const schema = boundedArray(z.number(), 20, { maxIssues: 1 }).refine((ids) => {
      refined += 1;
      return ids.every(Number.isFinite);
    });
    const result = schema.safeParse([null, null, null]);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues).toHaveLength(2);
    expect(refined).toBe(0);
  });

  it('валидный массив по-прежнему проходит в refine и сохраняет его отказ', () => {
    const schema = boundedArray(z.coerce.number(), 2).refine((ids) => new Set(ids).size === ids.length, 'Дубли');
    expect(schema.parse(['1', '2'])).toEqual([1, 2]);
    const duplicate = schema.safeParse([1, 1]);
    expect(duplicate.success).toBe(false);
    if (!duplicate.success) expect(duplicate.error.issues[0]?.message).toBe('Дубли');
  });
});

describe('новые CRM-встречи и файлы комментариев сохраняют свои пределы', () => {
  it.each([
    ['participantIds', meetingParticipantIdsSchema, MEETING_PARTICIPANT_IDS_MAX],
    ['attachmentIds', commentAttachmentIdsSchema, COMMENT_ATTACHMENT_IDS_MAX],
  ] as const)('%s: optional, граница и отказ до чтения лишних элементов', (_field, schema, max) => {
    expect(schema.parse(undefined)).toBeUndefined();
    expect(schema.parse([])).toEqual([]);
    expect(schema.parse(Array.from({ length: max }, (_, i) => i + 1))).toHaveLength(max);
    let reads = 0;
    const oversized = new Proxy(Array(max + 1).fill(1), {
      get(target, key, receiver) {
        if (typeof key === 'string' && /^\d+$/.test(key)) reads += 1;
        return Reflect.get(target, key, receiver);
      },
    });
    const issues = issuesOf(schema.safeParse(oversized));
    expect(issues).toHaveLength(1);
    expect(issues[0]?.code).toBe('too_big');
    expect(reads).toBe(0);
    expect(schema.safeParse([0]).success).toBe(false);
  });
});

function permission(role: 'admin' | 'member', extra: Record<string, unknown> = {}) {
  return { role, canView: true, canCreate: true, canEdit: true, canDelete: false, ...extra };
}

describe('внешние схемы домена', () => {
  it('notifications: граница, пустой ids и отказ max+1 одним issue', () => {
    expect(notificationsReadSchema.parse({})).toEqual({});
    expect(notificationsReadSchema.parse({ ids: [] })).toEqual({ ids: [] });
    const boundary = Array.from({ length: NOTIFICATION_READ_IDS_MAX }, (_, i) => i + 1);
    expect(notificationsReadSchema.parse({ ids: boundary }).ids).toHaveLength(NOTIFICATION_READ_IDS_MAX);
    const overflow = issuesOf(notificationsReadSchema.safeParse({
      ids: Array(NOTIFICATION_READ_IDS_MAX + 1).fill(null),
    }));
    expect(overflow).toHaveLength(1);
    expect(overflow[0]?.code).toBe('too_big');
    expect(overflow[0]?.path).toEqual(['ids']);

    const invalid = issuesOf(notificationsReadSchema.safeParse({
      ids: Array(20).fill(null),
    }));
    expect(invalid.length).toBeLessThanOrEqual(EXTERNAL_ARRAY_ISSUE_CAP + 1);
    expect(invalid.length).toBeGreaterThan(1);
  });

  it('calendar invite: валидная граница и overflow без разбора адресов', () => {
    const users = Array.from({ length: CALENDAR_INVITE_USER_IDS_MAX }, (_, i) => i + 1);
    expect(calendarInviteUserIdsSchema.parse(users)).toHaveLength(CALENDAR_INVITE_USER_IDS_MAX);
    expect(issuesOf(calendarInviteUserIdsSchema.safeParse([...users, users.length + 1]))).toHaveLength(1);
    const emails = Array.from({ length: CALENDAR_INVITE_EMAILS_MAX }, (_, i) => `u${i}@example.com`);
    expect(calendarInviteEmailsSchema.parse(emails)).toHaveLength(CALENDAR_INVITE_EMAILS_MAX);
    const badEmails = issuesOf(calendarInviteEmailsSchema.safeParse([
      ...emails,
      'not-an-email',
    ]));
    expect(badEmails).toHaveLength(1);
    expect(badEmails[0]?.code).toBe('too_big');
  });

  it('mail: прежние потолки, min категории и отказ до элементов', () => {
    expect(mailRecordAttachmentIdsSchema.parse(undefined)).toBeUndefined();
    expect(mailRecordAttachmentIdsSchema.parse(
      Array.from({ length: MAIL_RECORD_ATTACHMENT_IDS_MAX }, (_, i) => i + 1),
    )).toHaveLength(MAIL_RECORD_ATTACHMENT_IDS_MAX);
    expect(issuesOf(mailRecordAttachmentIdsSchema.safeParse(
      Array(MAIL_RECORD_ATTACHMENT_IDS_MAX + 1).fill(1),
    ))).toHaveLength(1);

    expect(mailBatchIdsSchema.parse([])).toEqual([]);
    expect(mailBatchIdsSchema.parse(Array.from({ length: MAIL_BATCH_IDS_MAX }, (_, i) => i + 1)))
      .toHaveLength(MAIL_BATCH_IDS_MAX);
    expect(issuesOf(mailBatchIdsSchema.safeParse(Array(MAIL_BATCH_IDS_MAX + 1).fill(null))))
      .toHaveLength(1);

    expect(issuesOf(mailCategoryIdsSchema.safeParse([]))).toHaveLength(1);
    expect(mailCategoryIdsSchema.parse([1])).toEqual([1]);
    expect(mailCategoryIdsSchema.parse(Array.from({ length: MAIL_CATEGORY_IDS_MAX }, (_, i) => i + 1)))
      .toHaveLength(MAIL_CATEGORY_IDS_MAX);
    expect(issuesOf(mailCategoryIdsSchema.safeParse(Array(MAIL_CATEGORY_IDS_MAX + 1).fill(1))))
      .toHaveLength(1);

    expect(mailConvertAssigneeIdsSchema.parse([7])).toEqual([7]);
    expect(issuesOf(mailConvertAssigneeIdsSchema.safeParse(
      Array(MAIL_CONVERT_ASSIGNEE_IDS_MAX + 1).fill(-1),
    ))).toHaveLength(1);
  });

  it('admin и planner: граница принимается, лишнее отбрасывается, знак id планировщика прежний', () => {
    const fieldRow = { fieldKey: 'title', role: 'member' as const, canView: true, canEdit: false };
    const fields = Array.from({ length: ADMIN_FIELD_PERMISSIONS_MAX }, () => fieldRow);
    expect(fieldPermissionsSchema.parse(fields)).toHaveLength(ADMIN_FIELD_PERMISSIONS_MAX);
    expect(issuesOf(fieldPermissionsSchema.safeParse([...fields, fieldRow]))).toHaveLength(1);

    const roles = [permission('admin'), permission('member')];
    expect(rolePermissionsSchema.parse(roles)).toEqual(roles);
    const withScope = rolePermissionsSchema.parse([permission('admin', { rowScope: 'own' })]);
    expect(withScope[0]).not.toHaveProperty('rowScope');
    expect(rolePermissionsWithScopeSchema.parse([permission('member', { rowScope: 'team' })])[0])
      .toMatchObject({ rowScope: 'team' });
    expect(issuesOf(rolePermissionsSchema.safeParse(
      Array(ADMIN_ROLE_PERMISSIONS_MAX + 1).fill(permission('admin')),
    ))).toHaveLength(1);

    expect(adminUserSectionsSchema.parse(null)).toBeNull();
    expect(adminUserSectionsSchema.parse(undefined)).toBeUndefined();
    const sections = Array.from({ length: ADMIN_USER_SECTIONS_MAX }, (_, i) => `section-${i}`);
    expect(adminUserSectionsSchema.parse(sections)).toHaveLength(ADMIN_USER_SECTIONS_MAX);
    expect(issuesOf(adminUserSectionsSchema.safeParse([...sections, 'extra']))).toHaveLength(1);

    expect(plannerAssigneeIdsSchema.parse([-2, 0, 4])).toEqual([-2, 0, 4]);
    expect(plannerAssigneeIdsSchema.parse(
      Array.from({ length: PLANNER_ASSIGNEE_IDS_MAX }, (_, i) => i),
    )).toHaveLength(PLANNER_ASSIGNEE_IDS_MAX);
    expect(issuesOf(plannerAssigneeIdsSchema.safeParse(
      Array(PLANNER_ASSIGNEE_IDS_MAX + 1).fill(1),
    ))).toHaveLength(1);
  });

  it('mutedTypes: потолок длины совпадает с константой маршрута', () => {
    expect(NOTIFICATION_MUTED_TYPES_MAX).toBe(64);
    const types = Array.from({ length: NOTIFICATION_MUTED_TYPES_MAX }, (_, i) => `t${i}`);
    expect(() => assertExternalArrayLength(types, NOTIFICATION_MUTED_TYPES_MAX, 'mutedTypes')).not.toThrow();
    expect(() => assertExternalArrayLength(
      [...types, 'overflow'],
      NOTIFICATION_MUTED_TYPES_MAX,
      'mutedTypes',
    )).toThrow(/не больше 64/);
  });
});

describe('маршруты используют раннюю проверку и не ослабляют гейты', () => {
  const server = readFileSync(join(here, '../server.ts'), 'utf8');
  const email = readFileSync(join(here, '../email/routes.ts'), 'utf8');
  const calendar = readFileSync(join(here, '../calendar/routes.ts'), 'utf8');
  const admin = readFileSync(join(here, '../admin.ts'), 'utf8');
  const planners = readFileSync(join(here, '../planners/routes.ts'), 'utf8');

  it('notifications и права остаются за requireAuth / requireRole', () => {
    const recordExtras = readFileSync(join(here, '../routes/record-extras-routes.ts'), 'utf8');
    const gate = server.indexOf("app.use('/api', requireAuth)");
    const read = server.indexOf('notificationsReadSchema.parse');
    const perms = server.indexOf('permissions: rolePermissionsSchema');
    expect(gate).toBeGreaterThan(0);
    expect(read).toBeGreaterThan(gate);
    expect(perms).toBeGreaterThan(gate);
    expect(server.indexOf("app.use('/api', recordExtrasRouter)")).toBeGreaterThan(gate);
    expect(server).toContain("app.use('/api', requireRole('owner', 'admin'), adminRouter)");
    expect(server).toContain('assertExternalArrayLength(body.mutedTypes, NOTIFICATION_MUTED_TYPES_MAX');
    expect(recordExtras).toContain('attachmentIds: commentAttachmentIdsSchema');
    expect(recordExtras).not.toContain('z.array(');
    expect(server).not.toContain('ids: z.array(z.number().int().positive()).optional()');
    expect(server).not.toContain('permissions: z.array(permissionInputSchema)');
  });

  it('calendar, email, admin и planner подключают ограниченные схемы', () => {
    expect(calendar).toContain('calendarInviteUserIdsSchema');
    expect(calendar).toContain('calendarInviteEmailsSchema');
    expect(calendar).toContain('participantIds: meetingParticipantIdsSchema');
    expect(calendar).not.toContain('z.array(z.number().int().positive()).optional()');
    expect(calendar).not.toContain('z.array(z.string().email()).optional()');

    expect(email).toContain('mailRecordAttachmentIdsSchema');
    expect(email).toContain('mailBatchIdsSchema');
    expect(email).toContain('mailCategoryIdsSchema');
    expect(email).toContain('mailConvertAssigneeIdsSchema');
    expect(email).not.toContain('z.array(z.number().int().positive())');

    expect(admin).toContain('fieldPermissionsSchema');
    expect(admin).toContain('rolePermissionsWithScopeSchema');
    expect(admin).toContain('adminUserSectionsSchema');
    expect(admin).not.toContain('z.array(fieldPermissionInputSchema)');
    expect(admin).not.toContain('z.array(permissionWithScopeSchema)');
    expect(admin).not.toContain('z.array(z.string().min(1).max(60))');

    expect(planners).toContain('plannerAssigneeIdsSchema');
    expect(planners).toContain('const onlyAdmins = requireRole(\'owner\', \'admin\')');
    expect(planners).not.toContain('z.array(z.number().int())');
  });
});

describe('оставшиеся внешние массивы server.ts и почтового вебхука', () => {
  const verifyBody = z.object({ apply: dadataApplyFieldsSchema });
  const partyFields = ['legal_name', 'kpp', 'ogrn', 'legal_address', 'ceo'] as const;

  function expectOverflow(schema: z.ZodTypeAny, length: number): void {
    const sample = unreadItems(length);
    const issues = issuesOf(schema.safeParse(sample.values));
    expect(issues).toHaveLength(1);
    expect(issues[0]?.code).toBe('too_big');
    expect(sample.reads()).toBe(0);
  }

  it('колонки, архив и быстрая карточка: прежние min/max, optional и отказ до элементов', () => {
    const columns = Array.from({ length: BOARD_COLUMN_IDS_MAX }, (_, i) => i + 1);
    expect(boardColumnIdsSchema.parse(columns)).toHaveLength(BOARD_COLUMN_IDS_MAX);
    expect(issuesOf(boardColumnIdsSchema.safeParse([]))[0]?.code).toBe('too_small');
    expectOverflow(boardColumnIdsSchema, BOARD_COLUMN_IDS_MAX + 1);
    const shortInvalid = issuesOf(boardColumnIdsSchema.safeParse(Array(5).fill(null)));
    expect(shortInvalid.length).toBeGreaterThan(1);
    expect(shortInvalid.length).toBeLessThanOrEqual(EXTERNAL_ARRAY_ISSUE_CAP + 1);

    const boards = Array.from({ length: BOARD_ARCHIVE_IDS_MAX }, (_, i) => i + 1);
    expect(boardArchiveIdsSchema.parse(boards)).toHaveLength(BOARD_ARCHIVE_IDS_MAX);
    expect(issuesOf(boardArchiveIdsSchema.safeParse([]))[0]?.code).toBe('too_small');
    expectOverflow(boardArchiveIdsSchema, BOARD_ARCHIVE_IDS_MAX + 1);

    expect(boardQuickCardAssigneeIdsSchema.parse(undefined)).toBeUndefined();
    expect(boardQuickCardAssigneeIdsSchema.parse([])).toEqual([]);
    expect(boardQuickCardAssigneeIdsSchema.parse(
      Array.from({ length: BOARD_QUICK_CARD_ASSIGNEE_IDS_MAX }, (_, i) => i + 1),
    )).toHaveLength(BOARD_QUICK_CARD_ASSIGNEE_IDS_MAX);
    expectOverflow(boardQuickCardAssigneeIdsSchema, BOARD_QUICK_CARD_ASSIGNEE_IDS_MAX + 1);
  });

  it('экспорт: граница 10000, пустой и отсутствующий ids, overflow без чтения элементов', () => {
    expect(recordExportIdsSchema.parse(undefined)).toBeUndefined();
    expect(recordExportIdsSchema.parse([])).toEqual([]);
    const boundary = Array.from({ length: RECORD_EXPORT_IDS_MAX }, (_, i) => i + 1);
    expect(recordExportIdsSchema.parse(boundary)).toHaveLength(RECORD_EXPORT_IDS_MAX);
    expectOverflow(recordExportIdsSchema, RECORD_EXPORT_IDS_MAX + 1);
    const invalid = issuesOf(recordExportIdsSchema.safeParse(Array(20).fill(-1)));
    expect(invalid.length).toBeGreaterThan(1);
    expect(invalid.length).toBeLessThanOrEqual(EXTERNAL_ARRAY_ISSUE_CAP + 1);
  });

  it('DaData apply: default [], каталог и прежний потолок 10', () => {
    expect(DADATA_APPLY_FIELDS_MAX).toBe(10);
    expect(verifyBody.parse({})).toEqual({ apply: [] });
    expect(verifyBody.parse({ apply: [] })).toEqual({ apply: [] });
    const boundary = [...partyFields, ...partyFields];
    expect(boundary).toHaveLength(DADATA_APPLY_FIELDS_MAX);
    expect(verifyBody.parse({ apply: boundary }).apply).toEqual(boundary);
    const sample = unreadItems(DADATA_APPLY_FIELDS_MAX + 1);
    const issues = issuesOf(verifyBody.safeParse({ apply: sample.values }));
    expect(issues).toHaveLength(1);
    expect(issues[0]?.code).toBe('too_big');
    expect(issues[0]?.path).toEqual(['apply']);
    expect(sample.reads()).toBe(0);
    const invalid = issuesOf(verifyBody.safeParse({ apply: Array(6).fill('nope') }));
    expect(invalid.length).toBeGreaterThan(1);
    expect(invalid.length).toBeLessThanOrEqual(EXTERNAL_ARRAY_ISSUE_CAP + 1);
    expect(issuesOf(verifyBody.safeParse({ apply: null }))[0]?.code).toBe('invalid_type');
  });

  it('to вебхука: строка без потолка массива, граница массива и overflow до элементов', () => {
    expect(INBOUND_EMAIL_RECIPIENTS_MAX).toBe(50);
    const single = `${'a'.repeat(2000)}@example.com`;
    expect(inboundEmailToSchema.parse(single)).toBe(single);
    expect(inboundEmailToSchema.parse('task-42@inbox.avateam.app')).toBe('task-42@inbox.avateam.app');
    const boundary = Array.from({ length: INBOUND_EMAIL_RECIPIENTS_MAX }, (_, i) => `u${i}@example.com`);
    expect(inboundEmailToSchema.parse(boundary)).toEqual(boundary);
    expect(inboundEmailToSchema.parse([])).toEqual([]);
    const sample = unreadItems(INBOUND_EMAIL_RECIPIENTS_MAX + 1);
    const issues = issuesOf(inboundEmailToSchema.safeParse(sample.values));
    expect(issues).toHaveLength(1);
    expect(issues[0]?.code).toBe('too_big');
    expect(sample.reads()).toBe(0);
    const invalid = issuesOf(inboundEmailToSchema.safeParse(Array(12).fill(1)));
    expect(invalid.length).toBeGreaterThan(1);
    expect(invalid.length).toBeLessThanOrEqual(EXTERNAL_ARRAY_ISSUE_CAP + 1);
    expect(issuesOf(inboundEmailToSchema.safeParse(null))[0]?.code).toBe('invalid_type');
  });

  it('схемы подключены, наивный z.array в server.ts убран, гейты авторизации на месте', () => {
    const server = readFileSync(join(here, '../server.ts'), 'utf8');
    const boards = readFileSync(join(here, '../routes/boards-routes.ts'), 'utf8');
    const records = readFileSync(join(here, '../routes/records-routes.ts'), 'utf8');
    const contactsDadata = readFileSync(join(here, '../routes/contacts-dadata-routes.ts'), 'utf8');
    const webhook = readFileSync(join(here, '../email/inbound-webhook.ts'), 'utf8');
    const gate = server.indexOf("app.use('/api', requireAuth)");
    expect(server).not.toContain('z.array(');
    expect(boards).not.toContain('z.array(');
    expect(records).not.toContain('z.array(');
    expect(contactsDadata).not.toContain('z.array(');
    expect(boards).toContain('columnIds: boardColumnIdsSchema');
    expect(boards).toContain('boardIds: boardArchiveIdsSchema');
    expect(boards).toContain('assigneeIds: boardQuickCardAssigneeIdsSchema');
    expect(records).toContain('recordExportIdsSchema.parse');
    expect(contactsDadata).toContain('apply: dadataApplyFieldsSchema');
    expect(contactsDadata).toContain("if (!(await can('counterparty', req.auth!.role, 'edit'))");
    expect(server.indexOf("app.use('/api', boardsRouter)")).toBeGreaterThan(gate);
    expect(server.indexOf("app.use('/api', recordsRouter)")).toBeGreaterThan(gate);
    expect(server.indexOf("app.use('/api', contactsDadataRouter)")).toBeGreaterThan(gate);
    // Потолок тела и raw verify живут в parser middleware Sol. Имя реализации
    // (express.json или security/json-body) здесь не фиксируем.
    expect(server).toContain('if (err instanceof z.ZodError)');
    const webhookRoute = server.indexOf("app.post('/api/inbound/email/webhook', inboundGuard");
    expect(webhookRoute).toBeGreaterThan(0);
    expect(webhookRoute).toBeLessThan(gate);
    expect(webhook).toContain('inboundEmailToSchema');
    expect(webhook).not.toContain('z.array(');
    expect(webhook).not.toContain('z.union(');
  });
});

describe('900000 элементов на loopback при heap 64', () => {
  it('уведомления: 4xx одним issue, процесс жив', () => {
    const script = join(here, '__tests__/bounded-array.heap-repro.ts');
    const result = spawnSync(process.execPath, ['--max-old-space-size=64', '--import', 'tsx', script], {
      cwd: apiRoot,
      encoding: 'utf8',
      timeout: 30_000,
    });
    const output = `${result.stdout}\n${result.stderr}`;
    expect(result.status, output).toBe(0);
    const line = result.stdout.trim().split('\n').filter(Boolean).at(-1) ?? '';
    const report = JSON.parse(line) as {
      status: number;
      issues: number;
      body_bytes: number;
      response_bytes: number;
      elapsed_ms: number;
      followup_status: number;
      exec_argv: string[];
      heap_size_limit: number;
    };
    expect(report.status).toBe(400);
    expect(report.issues).toBe(1);
    expect(report.body_bytes).toBeLessThanOrEqual(5 * 1024 * 1024);
    expect(report.response_bytes).toBeLessThan(8000);
    expect(report.elapsed_ms).toBeLessThan(5000);
    expect(report.followup_status).toBe(200);
    expect(report.exec_argv).toContain('--max-old-space-size=64');
    // На Node 24 предел old space 64 МиБ виден как heap_size_limit 256 МиБ, не как дефолт ~1.7 ГиБ.
    expect(report.heap_size_limit).toBeLessThan(512 * 1024 * 1024);
  }, 40_000);

  it('экспорт ids: 900000 невалидных элементов дают 4xx без OOM', () => {
    const script = join(here, '__tests__/bounded-array.export-heap-repro.ts');
    const result = spawnSync(process.execPath, ['--max-old-space-size=64', '--import', 'tsx', script], {
      cwd: apiRoot,
      encoding: 'utf8',
      timeout: 30_000,
    });
    const output = `${result.stdout}\n${result.stderr}`;
    expect(result.status, output).toBe(0);
    const line = result.stdout.trim().split('\n').filter(Boolean).at(-1) ?? '';
    const report = JSON.parse(line) as {
      status: number;
      issues: number;
      error: string;
      body_bytes: number;
      response_bytes: number;
      elapsed_ms: number;
      followup_status: number;
      exec_argv: string[];
      heap_size_limit: number;
    };
    expect(report.status).toBe(400);
    expect(report.issues).toBe(1);
    expect(report.error).toContain('не больше 10000');
    expect(report.body_bytes).toBeLessThanOrEqual(5 * 1024 * 1024);
    expect(report.response_bytes).toBeLessThan(8000);
    expect(report.elapsed_ms).toBeLessThan(5000);
    expect(report.followup_status).toBe(200);
    expect(report.exec_argv).toContain('--max-old-space-size=64');
    expect(report.heap_size_limit).toBeLessThan(512 * 1024 * 1024);
  }, 40_000);

  it('пропущенное обязательное поле boundedArray даёт «не заполнено: <field>», а не-массив — «ожидается массив»', () => {
    const schema = z.object({ ids: mailBatchIdsSchema });
    const missing = schema.safeParse({});
    expect(missing.success).toBe(false);
    if (!missing.success) {
      expect(zodMessage(missing.error)).toBe('Запрос не принят: не заполнено: ids');
    }
    const wrongType = schema.safeParse({ ids: 'not-an-array' });
    expect(wrongType.success).toBe(false);
    if (!wrongType.success) {
      expect(zodMessage(wrongType.error)).toBe('Запрос не принят: ids: ожидается массив');
    }
  });

  it('strict-элементы + downstream .transform() не роняют safeParse на z.NEVER при unrecognized_keys', () => {
    const schema = boundedArray(z.object({ a: z.string() }).strict(), 5)
      .transform((xs) => xs.map((x) => x.a));
    const res = schema.safeParse([{ a: 'ok', extra: 1 }]);
    expect(res.success).toBe(false);
    if (!res.success) {
      expect(res.error.issues.some((i) => i.code === 'unrecognized_keys')).toBe(true);
    }
  });
});
