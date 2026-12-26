import { describe, expect, it } from 'vitest';
import type { Board, IntakeItem } from '../api';
import {
  dateInDays,
  defaultAcceptForm,
  extraLabels,
  groupIntake,
  intakeType,
  matchesFilter,
  mergePlan,
  nextDutyUserId,
  plural,
  relativeAge,
  runMates,
  severityLabel,
  suggestBoard,
} from './intake-rows';

const item = (over: Partial<IntakeItem> = {}): IntakeItem => ({
  id: 1,
  title: 'Задача',
  statusKey: 'new',
  projectId: 5,
  projectName: 'Проект',
  priority: null,
  severity: null,
  area: null,
  module: null,
  assignees: [],
  gitIssueUrl: null,
  gitRepoPath: null,
  gitIssueIid: null,
  intakeState: 'open',
  snoozedUntil: null,
  waitAuthorReply: false,
  createdAt: '2026-12-13T10:00:00.000Z',
  duplicateHints: [],
  authorId: 1,
  authorName: 'Анна',
  authorKind: 'person',
  labels: [],
  excerpt: null,
  rejectReason: null,
  resolution: null,
  triagedAt: null,
  rejectCode: null,
  triagedByName: null,
  gitlabClosed: null,
  gitlabState: null,
  ...over,
});

const agent = (id: number, createdAt: string, authorId = 9): IntakeItem =>
  item({ id, createdAt, authorId, authorName: 'QA-агент', authorKind: 'agent' });

describe('intake-rows', () => {
  it('группы: люди, прогоны агента по разрыву во времени, задачи GitLab без автора', () => {
    const groups = groupIntake([
      item({ id: 1 }),
      agent(10, '2026-12-13T11:20:00.000Z'),
      agent(11, '2026-12-13T11:05:00.000Z'),
      agent(12, '2026-12-12T08:00:00.000Z'),
      agent(20, '2026-12-13T11:10:00.000Z', 7),
      item({ id: 30, authorKind: 'integration', authorName: 'GitLab' }),
    ], { 9: { triaged: 9, accepted: 4, rejected: 0, reasons: {} }, 7: { triaged: 0, accepted: 0, rejected: 0, reasons: {} } });

    expect(groups.map((g) => [g.kind, g.items.map((i) => i.id)])).toEqual([
      ['people', [1]],
      ['run', [10, 11]],
      ['run', [20]],
      ['run', [12]],
      ['integration', [30]],
    ]);
    expect(groups[1]!.title).toContain('Прогон: QA-агент');
    expect(groups[1]!.title).toContain('2 задачи');
    expect(groups[1]!.acceptedPct).toBe(44);
    expect(groups[2]!.acceptedPct).toBeNull();
    expect(runMates(groups, 10).map((i) => i.id)).toEqual([11]);
    expect(runMates(groups, 1)).toEqual([]);
  });

  it('фильтры: люди, агенты, похожие на дубль', () => {
    const dup = item({ duplicateHints: [{ id: 2, title: 'т', statusKey: null, projectId: null, projectName: null, similarityPct: 50 }] });
    expect(matchesFilter(item(), 'people')).toBe(true);
    expect(matchesFilter(item(), 'agents')).toBe(false);
    expect(matchesFilter(item({ authorKind: 'integration' }), 'people')).toBe(false);
    expect(matchesFilter(dup, 'dups')).toBe(true);
    expect(matchesFilter(item(), 'dups')).toBe(false);
    expect(matchesFilter(item(), 'all')).toBe(true);
  });

  it('тип и прочие метки: серьёзность и компонент в метках не повторяются', () => {
    expect(intakeType(['Модуль::Задачи', 'Баг'])).toEqual({ label: 'Баг', tone: 'bug' });
    expect(intakeType(['type::feature'])).toEqual({ label: 'Предложение', tone: 'feature' });
    expect(intakeType(['frontend'])).toBeNull();
    expect(extraLabels(['Баг', 'Приоритет::P1', 'severity::high', 'area::api', 'P2', 'frontend', 'QA'])).toEqual(['frontend', 'QA']);
  });

  it('серьёзность: P0–P3 и слова приводятся к одной подписи', () => {
    expect(severityLabel('critical')).toBe('P0 · блокер');
    expect(severityLabel('P1')).toBe('P1 — Высокий');
    expect(severityLabel(null)).toBeNull();
    expect(severityLabel('нестандарт')).toBe('нестандарт');
  });

  it('возраст задачи и дата откладывания', () => {
    const now = new Date(2026, 11, 13, 15, 0, 0);
    expect(relativeAge(new Date(2026, 11, 13, 14, 40).toISOString(), now)).toBe('20 мин');
    expect(relativeAge(new Date(2026, 11, 13, 12, 0).toISOString(), now)).toBe('3 ч');
    expect(relativeAge(new Date(2026, 11, 12, 9, 0).toISOString(), now)).toBe('вчера');
    expect(relativeAge(new Date(2026, 11, 10, 9, 0).toISOString(), now)).toBe('3 дн');
    expect(dateInDays(14, now)).toBe('2026-12-27');
    expect(plural(1, 'задача', 'задачи', 'задач')).toBe('задача');
    expect(plural(12, 'задача', 'задачи', 'задач')).toBe('задач');
    expect(plural(23, 'задача', 'задачи', 'задач')).toBe('задачи');
  });

  it('форма «Принять»: доска проекта задачи, колонка бэклога, исполнитель только из разрешённых', () => {
    const boards = [
      { id: 1, projectId: 4, columns: [{ id: 11, stage: 'active' }] },
      { id: 2, projectId: 5, columns: [{ id: 21, stage: 'active' }, { id: 22, stage: 'backlog' }] },
    ] as unknown as Board[];
    const form = defaultAcceptForm(
      item({ severity: 'P2', module: 'почта', assignees: [{ id: 3, name: 'Бот', role: 'assignee' }] }),
      boards,
      new Set([1, 2]),
    );
    expect(form).toEqual({ projectId: 5, boardId: 2, needsBoard: false, columnId: 22, severity: 'medium', area: 'почта', assigneeId: null, reason: '' });
    expect(defaultAcceptForm(item({ projectId: null }), [], new Set())).toMatchObject({ boardId: null, needsBoard: false });
  });

  it('служебная учётка GitLab не предлагается исполнителем, человек — предлагается', () => {
    const assignees = [{ id: 9, name: 'GitLab', role: 'assignee' as const }];
    const form = (over: Parameters<typeof item>[0]) => defaultAcceptForm(item({ assignees, authorId: 9, ...over }), [], new Set([9]));
    expect(form({ authorKind: 'integration' }).assigneeId).toBeNull();
    expect(form({ authorKind: 'person' }).assigneeId).toBe(9);
  });

  describe('какую доску предложить', () => {
    const board = (id: number, projectId: number | null) => ({ id, projectId, columns: [{ id: id * 10, stage: 'backlog' }] });
    const boards = [board(1, 5), board(2, 5), board(3, 5), board(7, 6)] as unknown as Board[];

    it('единственная доска проекта подставляется сама', () => {
      expect(suggestBoard(6, boards, {})).toEqual({ board: boards[3], needsBoard: false });
      expect(defaultAcceptForm(item({ projectId: 6 }), boards, new Set())).toMatchObject({ projectId: 6, boardId: 7, columnId: 70, needsBoard: false });
    });

    it('досок несколько и выбора не было — первая не подставляется, доску надо выбрать', () => {
      expect(suggestBoard(5, boards, {})).toEqual({ board: null, needsBoard: true });
      expect(defaultAcceptForm(item(), boards, new Set())).toMatchObject({ projectId: 5, boardId: null, columnId: null, needsBoard: true });
    });

    it('досок несколько — подставляется та, что человек выбирал для этого проекта', () => {
      expect(suggestBoard(5, boards, { p5: 2 }).board).toBe(boards[1]);
      expect(defaultAcceptForm(item(), boards, new Set(), { p5: 2 })).toMatchObject({ boardId: 2, columnId: 20, needsBoard: false });
    });

    it('запомненная доска закрыта или чужая — снова спросить', () => {
      expect(suggestBoard(5, boards, { p5: 99 })).toEqual({ board: null, needsBoard: true });
      expect(suggestBoard(5, boards, { p5: 7 })).toEqual({ board: null, needsBoard: true });
    });

    it('задача без проекта и проект без досок: чужая доска не подставляется, поле «Проект» — все проекты', () => {
      expect(defaultAcceptForm(item({ projectId: null }), boards, new Set(), { p5: 2 }))
        .toMatchObject({ projectId: null, boardId: null, needsBoard: true });
      expect(defaultAcceptForm(item({ projectId: 9 }), boards, new Set()))
        .toMatchObject({ projectId: null, boardId: null, needsBoard: true });
      // Единственная на всю систему доска чужого проекта — тоже не «своя».
      expect(defaultAcceptForm(item({ projectId: null }), [boards[3]!], new Set())).toMatchObject({ boardId: null, needsBoard: true });
    });
  });

  it('склейка: из двух входящих закрывается более новая; задача в работе остаётся основной', () => {
    const older = item({ id: 412, createdAt: '2026-12-10T10:00:00.000Z' });
    const newer = item({ id: 415, createdAt: '2026-12-11T10:00:00.000Z' });
    const hint = (id: number) => ({ id, title: 'т', statusKey: null, projectId: null, projectName: null, similarityPct: 91 });
    expect(mergePlan(older, hint(415), [older, newer])).toEqual({ sourceId: 415, targetId: 412 });
    expect(mergePlan(newer, hint(412), [older, newer])).toEqual({ sourceId: 415, targetId: 412 });
    expect(mergePlan(newer, hint(377), [older, newer])).toEqual({ sourceId: 415, targetId: 377 });
  });

  it('следующий дежурный: по кругу, пропуская тех, кому нельзя назначать', () => {
    expect(nextDutyUserId([1, 77, 9, 2], 2, new Set([1, 2]))).toBe(2);
    expect(nextDutyUserId([], 0, new Set([1]))).toBeNull();
  });
});
