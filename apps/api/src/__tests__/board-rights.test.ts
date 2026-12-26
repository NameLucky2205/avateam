// GitLab #133: маршруты управления досками проверяли только доступ, а не право.
// Здесь — чистые правила без базы (dev/board-rights.ts).
import { describe, expect, it } from 'vitest';
import {
  boardCreateVerdict, boardManageVerdict,
  BOARD_CREATE_DENIED, BOARD_CREATE_NO_PROJECT_DENIED, BOARD_MANAGE_DENIED,
  type BoardManageFacts,
} from '../dev/board-rights.js';

const facts = (patch: Partial<BoardManageFacts> = {}): BoardManageFacts => ({
  accountRole: 'member', actorId: 7, boardCreatedBy: 1, projectOwnerId: 2, ...patch,
});

describe('настраивать доску', () => {
  it('администратор и владелец аккаунта — любую', () => {
    expect(boardManageVerdict(facts({ accountRole: 'admin' }))).toEqual({ ok: true });
    expect(boardManageVerdict(facts({ accountRole: 'owner' }))).toEqual({ ok: true });
  });

  it('создатель доски и хозяин её проекта — да', () => {
    expect(boardManageVerdict(facts({ boardCreatedBy: 7 }))).toEqual({ ok: true });
    expect(boardManageVerdict(facts({ projectOwnerId: 7 }))).toEqual({ ok: true });
  });

  it('рядовой участник с доступом к доске — 403 с объяснением', () => {
    expect(boardManageVerdict(facts())).toEqual({ ok: false, status: 403, error: BOARD_MANAGE_DENIED });
  });

  it('доска без создателя и без проекта — только администратор', () => {
    expect(boardManageVerdict(facts({ boardCreatedBy: null, projectOwnerId: null })).ok).toBe(false);
    expect(boardManageVerdict(facts({ boardCreatedBy: null, projectOwnerId: null, accountRole: 'admin' })).ok).toBe(true);
  });
});

describe('завести доску', () => {
  it('в своём проекте — его создатель', () => {
    expect(boardCreateVerdict({ accountRole: 'member', actorId: 7, hasProject: true, projectOwnerId: 7 })).toEqual({ ok: true });
  });

  it('в чужом проекте — 403', () => {
    expect(boardCreateVerdict({ accountRole: 'member', actorId: 7, hasProject: true, projectOwnerId: 2 }))
      .toEqual({ ok: false, status: 403, error: BOARD_CREATE_DENIED });
  });

  it('без проекта (её видят все) — только администратор', () => {
    expect(boardCreateVerdict({ accountRole: 'member', actorId: 7, hasProject: false, projectOwnerId: null }))
      .toEqual({ ok: false, status: 403, error: BOARD_CREATE_NO_PROJECT_DENIED });
    expect(boardCreateVerdict({ accountRole: 'admin', actorId: 7, hasProject: false, projectOwnerId: null }).ok).toBe(true);
  });
});
