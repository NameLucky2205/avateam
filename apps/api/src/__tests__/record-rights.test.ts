// Жучки QA 19.10.2026 (№225–№232): кто что вправе делать с задачей. Правило
// владельца: менять — администратор, постановщик и исполнитель; наблюдатель
// только читает. Здесь — чистые правила без базы (record-rights.ts).
import { describe, expect, it } from 'vitest';
import {
  changeVerdict, deleteVerdict, logTimeVerdict, recordRights, removeMemberVerdict, timeEntryVerdict,
  LAST_ASSIGNEE_DENIED, OBSERVER_READ_ONLY, REMOVE_OTHERS_DENIED, TASK_CHANGE_DENIED, TASK_DELETE_DENIED,
  TASK_RESTORE_DENIED, TIME_ENTRY_DENIED, TIME_FOR_OTHERS_DENIED, TYPE_DELETE_DENIED, TYPE_RESTORE_DENIED,
  type RecordActor,
} from '../record-rights.js';

const actor = (patch: Partial<RecordActor> = {}): RecordActor => ({
  accountRole: 'member', actorId: 7, isAuthor: false, recordRoles: [], ...patch,
});

describe('менять задачу (№230)', () => {
  it('исполнитель, участник, постановщик, администратор — вправе', () => {
    expect(changeVerdict(actor({ recordRoles: ['assignee'] }), true)).toEqual({ ok: true });
    expect(changeVerdict(actor({ recordRoles: ['participant'] }), true)).toEqual({ ok: true });
    expect(changeVerdict(actor({ isAuthor: true }), true)).toEqual({ ok: true });
    expect(changeVerdict(actor({ accountRole: 'admin' }), true)).toEqual({ ok: true });
  });

  it('наблюдатель — только чтение, даже администратор и даже не у задачи', () => {
    const watcher = actor({ recordRoles: ['auditor'] });
    expect(changeVerdict(watcher, true)).toEqual({ ok: false, status: 403, error: OBSERVER_READ_ONLY });
    expect(changeVerdict({ ...watcher, accountRole: 'owner' }, true)).toMatchObject({ ok: false, status: 403 });
    expect(changeVerdict(watcher, false)).toMatchObject({ ok: false, status: 403 });
  });

  it('посторонний — отказ у задачи, но не у сделки (там права по типу)', () => {
    expect(changeVerdict(actor(), true)).toEqual({ ok: false, status: 403, error: TASK_CHANGE_DENIED });
    expect(changeVerdict(actor(), false)).toEqual({ ok: true });
  });

  it('внутренний вызов без человека не ограничен', () => {
    expect(changeVerdict(actor({ actorId: null, accountRole: null }), true)).toEqual({ ok: true });
  });
});

describe('удалить задачу (№231)', () => {
  it('исполнитель, не постановщик, — отказ с подсказкой «поставить на удаление»', () => {
    const v = deleteVerdict(actor({ recordRoles: ['assignee'] }), { isTask: true, canDeleteType: true });
    expect(v).toEqual({ ok: false, status: 403, error: TASK_DELETE_DENIED });
    expect(TASK_DELETE_DENIED).toContain('поставьте её на удаление');
  });

  it('постановщик и администратор — можно', () => {
    expect(deleteVerdict(actor({ isAuthor: true }), { isTask: true, canDeleteType: true }).ok).toBe(true);
    expect(deleteVerdict(actor({ accountRole: 'admin' }), { isTask: true, canDeleteType: true }).ok).toBe(true);
  });

  it('без права удаления типа не удаляет и постановщик', () => {
    expect(deleteVerdict(actor({ isAuthor: true }), { isTask: true, canDeleteType: false }))
      .toEqual({ ok: false, status: 403, error: TYPE_DELETE_DENIED });
  });

  it('не задача — решает право типа', () => {
    expect(deleteVerdict(actor(), { isTask: false, canDeleteType: true }).ok).toBe(true);
  });

  it('наблюдатель не удаляет', () => {
    expect(deleteVerdict(actor({ recordRoles: ['auditor'], isAuthor: true }), { isTask: true, canDeleteType: true }).ok).toBe(false);
  });

  it('восстановление из Корзины (#497) использует те же правила deleteVerdict с точными текстами отказа', () => {
    expect(deleteVerdict(actor({ isAuthor: true }), { isTask: true, canDeleteType: false, action: 'restore' }))
      .toEqual({ ok: false, status: 403, error: TYPE_RESTORE_DENIED });
    expect(deleteVerdict(actor({ recordRoles: ['auditor'], isAuthor: true }), { isTask: true, canDeleteType: true, action: 'restore' }))
      .toEqual({ ok: false, status: 403, error: OBSERVER_READ_ONLY });
    expect(deleteVerdict(actor({ recordRoles: ['assignee'] }), { isTask: true, canDeleteType: true, action: 'restore' }))
      .toEqual({ ok: false, status: 403, error: TASK_RESTORE_DENIED });
    expect(deleteVerdict(actor({ isAuthor: true }), { isTask: true, canDeleteType: true, action: 'restore' }))
      .toEqual({ ok: true });
    expect(deleteVerdict(actor({ accountRole: 'admin' }), { isTask: true, canDeleteType: true, action: 'restore' }))
      .toEqual({ ok: true });
    expect(deleteVerdict(actor(), { isTask: false, canDeleteType: true, action: 'restore' }))
      .toEqual({ ok: true });
  });
});

describe('снять человека с задачи (№229)', () => {
  const base = { isTask: true, requiresAssignee: true, targetUserId: 9, removesWorker: true, remainingAssignees: 1 };

  it('соисполнитель снимает другого — отказ', () => {
    expect(removeMemberVerdict(actor({ recordRoles: ['assignee'] }), base))
      .toEqual({ ok: false, status: 403, error: REMOVE_OTHERS_DENIED });
  });

  it('себя — можно', () => {
    expect(removeMemberVerdict(actor({ recordRoles: ['assignee'] }), { ...base, targetUserId: 7 }).ok).toBe(true);
  });

  it('постановщик и администратор снимают других', () => {
    expect(removeMemberVerdict(actor({ isAuthor: true }), base).ok).toBe(true);
    expect(removeMemberVerdict(actor({ accountRole: 'owner' }), base).ok).toBe(true);
  });

  it('последнего исполнителя не снимает никто', () => {
    const last = { ...base, remainingAssignees: 0 };
    expect(removeMemberVerdict(actor({ accountRole: 'admin' }), last))
      .toEqual({ ok: false, status: 409, error: LAST_ASSIGNEE_DENIED });
    expect(removeMemberVerdict(actor(), { ...last, targetUserId: 7 })).toMatchObject({ status: 409 });
  });

  it('последний исполнитель «Разработки» и снятие наблюдателя — можно', () => {
    expect(removeMemberVerdict(actor({ isAuthor: true }), { ...base, remainingAssignees: 0, requiresAssignee: false }).ok).toBe(true);
    expect(removeMemberVerdict(actor({ isAuthor: true }), { ...base, remainingAssignees: 0, removesWorker: false }).ok).toBe(true);
  });

  it('не задача — правило не применяется', () => {
    expect(removeMemberVerdict(actor(), { ...base, isTask: false }).ok).toBe(true);
  });
});

describe('время (№227, №232)', () => {
  it('своё время пишет любой, за коллегу — только руководитель', () => {
    expect(logTimeVerdict({ accountRole: 'member', actorId: 7, targetUserId: 7 }).ok).toBe(true);
    expect(logTimeVerdict({ accountRole: 'member', actorId: 7, targetUserId: 9 }))
      .toEqual({ ok: false, status: 403, error: TIME_FOR_OTHERS_DENIED });
    expect(logTimeVerdict({ accountRole: 'admin', actorId: 7, targetUserId: 9 }).ok).toBe(true);
  });

  it('правит запись тот, чьё время, тот, кто внёс, и администратор', () => {
    const entry = { entryUserId: 9, entryCreatedBy: 7 };
    expect(timeEntryVerdict({ accountRole: 'member', actorId: 7, ...entry }).ok).toBe(true);
    expect(timeEntryVerdict({ accountRole: 'member', actorId: 9, ...entry }).ok).toBe(true);
    expect(timeEntryVerdict({ accountRole: 'owner', actorId: 1, ...entry }).ok).toBe(true);
    expect(timeEntryVerdict({ accountRole: 'member', actorId: 5, ...entry }))
      .toEqual({ ok: false, status: 403, error: TIME_ENTRY_DENIED });
  });

  it('старая запись без «кто внёс» — по владельцу часов', () => {
    expect(timeEntryVerdict({ accountRole: 'member', actorId: 7, entryUserId: 9, entryCreatedBy: null }).ok).toBe(false);
  });
});

describe('права на запись для карточки (№228)', () => {
  const task = { isTask: true, canEditType: true, canDeleteType: true };

  it('наблюдатель видит запись только для чтения и знает почему', () => {
    const r = recordRights(actor({ recordRoles: ['auditor'] }), task);
    expect(r).toMatchObject({
      edit: false, changeStatus: false, delete: false, requestDelete: false, comment: false,
      addMembers: false, removeOthers: false, logTime: false, logTimeForOthers: false,
      readOnlyReason: OBSERVER_READ_ONLY,
    });
  });

  it('исполнитель меняет и ставит на удаление, но не удаляет и не снимает других', () => {
    const r = recordRights(actor({ recordRoles: ['assignee'] }), task);
    expect(r).toMatchObject({
      edit: true, changeStatus: true, delete: false, requestDelete: true, comment: true,
      addMembers: true, removeOthers: false, logTime: true, logTimeForOthers: false, readOnlyReason: null,
    });
  });

  it('постановщик удаляет и снимает других; администратор пишет время за коллег', () => {
    expect(recordRights(actor({ isAuthor: true }), task)).toMatchObject({ delete: true, removeOthers: true });
    expect(recordRights(actor({ accountRole: 'admin' }), task)).toMatchObject({ logTimeForOthers: true, delete: true });
  });

  it('посторонний комментирует, но не меняет — с подсказкой', () => {
    const r = recordRights(actor(), task);
    expect(r).toMatchObject({ edit: false, comment: true, readOnlyReason: TASK_CHANGE_DENIED });
  });

  it('без права правки типа — только чтение', () => {
    const r = recordRights(actor({ isAuthor: true }), { ...task, canEditType: false });
    expect(r.edit).toBe(false);
    expect(r.readOnlyReason).toContain('недоступно');
  });

  it('подзадача (GitLab #129): наблюдатель и посторонний не заводят, исполнитель и постановщик — да', () => {
    expect(recordRights(actor({ recordRoles: ['auditor'] }), task).addChild).toBe(false);
    expect(recordRights(actor({ recordRoles: ['auditor'], accountRole: 'admin' }), task).addChild).toBe(false);
    expect(recordRights(actor(), task).addChild).toBe(false);
    expect(recordRights(actor({ recordRoles: ['assignee'] }), task).addChild).toBe(true);
    expect(recordRights(actor({ isAuthor: true }), task).addChild).toBe(true);
    expect(recordRights(actor({ accountRole: 'admin' }), task).addChild).toBe(true);
  });

  it('подзадача под сделкой или проектом — всем, кроме наблюдателя; право правки типа родителя не нужно', () => {
    const deal = { isTask: false, canEditType: false, canDeleteType: false };
    expect(recordRights(actor(), deal).addChild).toBe(true);
    expect(recordRights(actor({ recordRoles: ['auditor'] }), deal).addChild).toBe(false);
  });
});
