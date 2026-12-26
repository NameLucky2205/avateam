// Правила MR полного цикла, приоритет веток и строгое движение вперёд (GitLab #164, #355): без базы.
import { describe, expect, it } from 'vitest';
import { mrStateOf, statusForMr } from '../integrations/gitlab-mr.js';
import {
  canMoveForward,
  matchBranchSpecificity,
  normalizeGitMrRules,
  PRESET_GIT_MR_RULES,
  resolveMrStatus,
  type GitMrRule,
} from '../integrations/gitlab-mr-rules.js';

describe('состояние MR и куда двигать задачу', () => {
  it('черновик, открыт, влит, закрыт', () => {
    expect(mrStateOf({ state: 'opened', draft: true })).toBe('draft');
    expect(mrStateOf({ state: 'opened', work_in_progress: true })).toBe('draft');
    expect(mrStateOf({ state: 'opened', action: 'open' })).toBe('opened');
    expect(mrStateOf({ state: 'merged', action: 'merge' })).toBe('merged');
    expect(mrStateOf({ state: 'closed', action: 'close' })).toBe('closed');
  });

  it('черновик — в работу, открыт и влит — на проверку, закрыт — не двигаем (правила по умолчанию)', () => {
    expect(statusForMr('draft')).toBe('in_progress');
    expect(statusForMr('opened')).toBe('review');
    expect(statusForMr('merged')).toBe('review');
    expect(statusForMr('closed')).toBeNull();
  });
});

describe('правила MR по целевой ветке и приоритет совпадений (#355)', () => {
  it('точное совпадение > glob/префикс (более длинный > более короткий) > *', () => {
    expect(matchBranchSpecificity('main', 'main')).toBeGreaterThan(matchBranchSpecificity('main*', 'main'));
    expect(matchBranchSpecificity('release/2.0/*', 'release/2.0/rc1')).toBeGreaterThan(
      matchBranchSpecificity('release/*', 'release/2.0/rc1'),
    );
    expect(matchBranchSpecificity('release/*', 'release/1.0')).toBeGreaterThan(
      matchBranchSpecificity('*', 'release/1.0'),
    );
    expect(matchBranchSpecificity('release/*', 'staging')).toBe(0);
    expect(matchBranchSpecificity('main', 'main-v2')).toBe(0);
  });

  it('пресет staging → review, main → done, прочие ветки на merge — без действия', () => {
    expect(resolveMrStatus('draft', 'feature/x', PRESET_GIT_MR_RULES)).toBe('in_progress');
    expect(resolveMrStatus('opened', 'staging', PRESET_GIT_MR_RULES)).toBe('review');
    expect(resolveMrStatus('merged', 'staging', PRESET_GIT_MR_RULES)).toBe('review');
    expect(resolveMrStatus('merged', 'main', PRESET_GIT_MR_RULES)).toBe('done');
    expect(resolveMrStatus('merged', 'develop', PRESET_GIT_MR_RULES)).toBeNull();
    expect(resolveMrStatus('closed', 'main', PRESET_GIT_MR_RULES)).toBeNull();
  });

  it('statusKey: null («без действия») на более точной ветке перекрывает wildcard и glob', () => {
    const rules: GitMrRule[] = [
      { event: 'merged', branch: '*', statusKey: 'review' },
      { event: 'merged', branch: 'release/*', statusKey: 'done' },
      { event: 'merged', branch: 'release/hotfix', statusKey: null },
    ];
    expect(resolveMrStatus('merged', 'staging', rules)).toBe('review');
    expect(resolveMrStatus('merged', 'release/1.2', rules)).toBe('done');
    expect(resolveMrStatus('merged', 'release/hotfix', rules)).toBeNull();
  });

  it('пустой массив правил доски отключает автопереходы', () => {
    expect(resolveMrStatus('draft', 'main', [])).toBeNull();
    expect(resolveMrStatus('opened', 'main', [])).toBeNull();
    expect(resolveMrStatus('merged', 'main', [])).toBeNull();
  });

  it('normalizeGitMrRules отбрасывает мусор, обрезает пробелы и сохраняет null', () => {
    expect(normalizeGitMrRules(null)).toBeNull();
    expect(normalizeGitMrRules(undefined)).toBeNull();
    expect(normalizeGitMrRules('bad')).toBeNull();
    expect(normalizeGitMrRules([
      { event: 'merged', branch: ' main ', statusKey: ' done ' },
      { event: 'opened', branch: '*', statusKey: null },
      { event: 'closed', branch: '*', statusKey: 'done' },
      { event: 'draft', branch: '   ', statusKey: 'in_progress' },
    ])).toEqual([
      { event: 'merged', branch: 'main', statusKey: 'done' },
      { event: 'opened', branch: '*', statusKey: null },
    ]);
  });
});

describe('строго вперёд — canMoveForward (#355)', () => {
  const sNew = { key: 'new', position: 0, active: true };
  const sWork = { key: 'in_progress', position: 1, active: true };
  const sRev = { key: 'review', position: 2, active: true };
  const sDone = { key: 'done', position: 3, active: false };
  const sCancel = { key: 'cancelled', position: 4, active: false };

  it('разрешает движение строго вперёд, в том числе review → done', () => {
    expect(canMoveForward(null, sWork)).toBe(true);
    expect(canMoveForward(sNew, sWork)).toBe(true);
    expect(canMoveForward(sNew, sRev)).toBe(true);
    expect(canMoveForward(sWork, sRev)).toBe(true);
    expect(canMoveForward(sRev, sDone)).toBe(true);
  });

  it('запрещает движение назад, на тот же статус и из закрытых статусов', () => {
    expect(canMoveForward(sRev, sWork)).toBe(false);
    expect(canMoveForward(sWork, sNew)).toBe(false);
    expect(canMoveForward(sRev, sRev)).toBe(false);
    expect(canMoveForward(sDone, sRev)).toBe(false);
    expect(canMoveForward(sDone, sCancel)).toBe(false);
    expect(canMoveForward(sCancel, sDone)).toBe(false);
    expect(canMoveForward(sNew, null)).toBe(false);
  });
});
