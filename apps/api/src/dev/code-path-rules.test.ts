// Правила экрана «Код и выкладка» (GitLab #394): ветки и MR из журнала, откаты, видимость.
import { describe, expect, it } from 'vitest';
import {
  averageHours, codeAccess, currentMrs, isActiveBuild, isLostBuild, liveBranches, refKey, shasAfter, withRollbacks,
  type DeployRow, type MrRow, type PushRow,
} from './code-path-rules.js';

const ZERO = '0'.repeat(40);
const sha = (c: string): string => c.repeat(40);
const at = (hour: number): Date => new Date(Date.UTC(2026, 11, 1, hour));

function push(id: number, branch: string, after: string, over: Partial<PushRow> = {}): PushRow {
  return { id, repoId: 1, branch, before: sha('9'), after, userName: 'Автор', headTitle: `правка ${id}`, total: 1, shas: [after], at: at(id), ...over };
}
function mr(id: number, over: Partial<MrRow> = {}): MrRow {
  return {
    id, repoId: 1, iid: 7, title: 'Правка', state: 'opened', action: 'update', draft: false, source: 'feature/x', target: 'main',
    mergeSha: null, squashSha: null, headSha: sha('a'), headTitle: 'правка', createdAt: at(0).toISOString(), updatedAt: at(id).toISOString(),
    userName: 'Автор', reviewers: [], at: at(id), ...over,
  };
}
function deploy(id: number, pushEventId: number | null, over: Partial<DeployRow> = {}): DeployRow {
  return { id, repoId: 1, environment: 'production', tier: '', status: 'success', sha: sha('a'), ref: 'main', pushEventId, at: at(id), ...over };
}

describe('ветки из журнала', () => {
  it('последний push — голова, первый — начало работы; порядок строк не важен', () => {
    const b = liveBranches([push(3, 'feature/x', sha('b')), push(1, 'feature/x', sha('a'), { before: ZERO })]).get(refKey(1, 'feature/x'));
    expect(b).toMatchObject({ headSha: sha('b'), firstPushAt: at(1), lastPushAt: at(3), ownShas: [sha('a'), sha('b')], moreCommits: false });
  });

  it('удалённая ветка пропадает, заведённая заново начинается с нуля', () => {
    const gone = [push(1, 'x', sha('a')), push(2, 'x', ZERO, { shas: [] })];
    expect(liveBranches(gone).size).toBe(0);
    expect(liveBranches([...gone, push(3, 'x', sha('b'), { before: ZERO })]).get(refKey(1, 'x'))).toMatchObject({ ownShas: [sha('b')], firstPushAt: at(3) });
  });

  it('коммиты, приехавшие слиянием основной ветки, чужие', () => {
    const map = liveBranches([push(1, 'main', sha('a')), push(2, 'x', sha('c'), { shas: [sha('a'), sha('c')] })]);
    expect(map.get(refKey(1, 'x'))?.ownShas).toEqual([sha('c')]);
  });

  it('одно имя в двух репозиториях — две ветки; журнал видел не все коммиты', () => {
    const map = liveBranches([push(1, 'x', sha('a')), push(2, 'x', sha('b'), { repoId: 2, total: 45 })]);
    expect(map.size).toBe(2);
    expect([map.get(refKey(1, 'x'))?.moreCommits, map.get(refKey(2, 'x'))?.moreCommits]).toEqual([false, true]);
  });
});

describe('MR из журнала', () => {
  it('открытый ждёт с создания, а вышедший из черновика — с этого времени', () => {
    expect(currentMrs([mr(2), mr(5)]).get(refKey(1, 7))).toMatchObject({ state: 'opened', since: at(0) });
    expect(currentMrs([mr(2, { draft: true }), mr(4), mr(6)]).get(refKey(1, 7))).toMatchObject({ state: 'opened', since: at(4) });
  });

  it('запоздавшее «открыт» не оживляет влитый MR', () => {
    const v = currentMrs([mr(3, { state: 'merged', action: 'merge', mergeSha: sha('d') }), mr(4)]).get(refKey(1, 7));
    expect(v).toMatchObject({ state: 'merged', since: at(3), landedShas: [sha('d'), sha('a')] });
  });

  it('закрыли и открыли снова — ждёт с нового открытия; автор — кто открыл', () => {
    const v = currentMrs([
      mr(1, { action: 'open', userName: 'Открывший' }), mr(2, { state: 'closed', action: 'close' }), mr(3, { action: 'reopen', userName: 'Другой' }),
    ]).get(refKey(1, 7));
    expect(v).toMatchObject({ state: 'opened', since: at(3), author: 'Открывший' });
  });
});

describe('выкладки и сборки', () => {
  it('откат — удачная выкладка кода старее стоявшего; новые первыми', () => {
    const list = withRollbacks([deploy(1, 10), deploy(2, 20), deploy(3, 10), deploy(4, 10), deploy(5, 5, { status: 'failed' })]);
    expect(list.map((d) => [d.id, d.rollback])).toEqual([[5, false], [4, false], [3, true], [2, false], [1, false]]);
  });

  it('неизвестно, каким push-ем приехал код, — откатом не называем', () => {
    expect(withRollbacks([deploy(1, 10), deploy(2, null)]).some((d) => d.rollback)).toBe(false);
  });

  it('не выложено — всё, что приехало в ветку этапа после выложенного push-а', () => {
    const pushes = [push(1, 'main', sha('a')), push(2, 'main', sha('b')), push(3, 'test', sha('c'))];
    expect([...shasAfter(pushes, 1, 'main', 1)]).toEqual([sha('b')]);
    expect(shasAfter(pushes, 1, 'main', 2).size).toBe(0);
  });

  it('сборка без итога дольше суток потеряна, «manual» ждёт человека, а не раннера', () => {
    expect(isLostBuild('running', at(0), at(23))).toBe(false);
    expect(isLostBuild('running', at(0), at(25))).toBe(true);
    expect(isLostBuild('failed', at(0), at(25))).toBe(false);
    expect([isActiveBuild('pending'), isActiveBuild('manual')]).toEqual([true, false]);
  });

  it('среднее: нет данных — null, а не ноль', () => {
    expect(averageHours([])).toBeNull();
    expect(averageHours([[at(0), at(1)], [at(0), at(4)]])).toBe(2.5);
  });
});

describe('кому виден код', () => {
  const visible = new Set([1]);
  it('без задач — только тем, кто ведёт проект', () => {
    expect(codeAccess([], [], visible, true)).toEqual({ shown: true, orphan: true, tasks: [] });
    expect(codeAccess([], [], visible, false).shown).toBe(false);
  });

  it('только закрытые задачи — не виден никому и «без задачи» не назван', () => {
    expect(codeAccess([2], [], visible, true)).toEqual({ shown: false, orphan: false, tasks: [] });
  });

  it('явная связь главнее коммитов; в ответе только открытые задачи', () => {
    expect(codeAccess([2], [1], visible, true).shown).toBe(false);
    expect(codeAccess([], [1, 2], visible, false)).toEqual({ shown: true, orphan: false, tasks: [1] });
    expect(codeAccess([1, 2], [], visible, false).tasks).toEqual([1]);
  });
});
