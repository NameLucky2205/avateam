// Модульные и smoke-тесты экранов Batch 3D: «Замыслы» (#399), живая страница релиза и
// оглавление вики (#398), экран «Прогон агента» (#382).
// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App, type Component } from 'vue';
import { formatShortIdeaDate, ideaStatusLabel, matchesIdeaFilter, pluralVotes } from './ideas';
import { extractWikiHeadings, shortWikiDate } from './wiki-toc';

const {
  listIdeasMock,
  toggleVoteMock,
  releasePageMock,
  ensureReleasePageMock,
  getAgentRunMock,
  acceptIntakeMock,
  rejectIntakeMock,
} = vi.hoisted(() => ({
  listIdeasMock: vi.fn(),
  toggleVoteMock: vi.fn(),
  releasePageMock: vi.fn(),
  ensureReleasePageMock: vi.fn(),
  getAgentRunMock: vi.fn(),
  acceptIntakeMock: vi.fn(),
  rejectIntakeMock: vi.fn(),
}));

vi.mock('../api', () => ({
  api: {
    devIdeas: {
      list: listIdeasMock,
      create: vi.fn(),
      update: vi.fn(),
      addOption: vi.fn(),
      vote: toggleVoteMock,
      addComment: vi.fn(),
      decide: vi.fn(),
    },
    devAgentRuns: {
      list: vi.fn(async () => ({ items: [] })),
      get: getAgentRunMock,
      create: vi.fn(),
    },
    devIntake: {
      accept: acceptIntakeMock,
      reject: rejectIntakeMock,
    },
  },
}));

vi.mock('../api/kb', () => ({
  kbApi: {
    releasePage: releasePageMock,
    ensureReleasePage: ensureReleasePageMock,
    pageBacklinks: vi.fn(async () => []),
  },
}));

vi.mock('@/components/ui/sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import DevIdeasView from './DevIdeasView.vue';
import DevWikiReleasePage from './DevWikiReleasePage.vue';
import DevAgentRunView from './DevAgentRunView.vue';

let app: App | null = null;
let host: HTMLDivElement | null = null;

async function settle(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

async function mountComp(comp: Component, props: Record<string, unknown>): Promise<HTMLDivElement> {
  host = document.createElement('div');
  document.body.appendChild(host);
  app = createApp({ render: () => h(comp, props) });
  app.mount(host);
  await settle();
  return host;
}

afterEach(() => {
  app?.unmount();
  app = null;
  host?.remove();
  host = null;
});

describe('ideas.ts и wiki-toc.ts (чистые помощники)', () => {
  it('форматирует подписи статусов, фильтры и склонение голосов', () => {
    expect(ideaStatusLabel('ready')).toBe('ждёт решения');
    expect(ideaStatusLabel('accepted')).toBe('делаем');
    expect(matchesIdeaFilter({ status: 'draft' }, 'discussing')).toBe(true);
    expect(matchesIdeaFilter({ status: 'accepted' }, 'discussing')).toBe(false);
    expect(pluralVotes(1)).toBe('1 голос');
    expect(pluralVotes(3)).toBe('3 голоса');
    expect(pluralVotes(5)).toBe('5 голосов');
    expect(formatShortIdeaDate('2026-04-20T10:00:00Z')).toMatch(/\d/);
  });

  it('извлекает оглавление H1-H3 из блоков вики без тегов и пустых строк', () => {
    const headings = extractWikiHeadings([
      { type: 'text', html: '<h2>Зачем этот релиз</h2><p>Текст</p><h3>Детали &amp; ссылки</h3><h2>  </h2>' },
    ]);
    expect(headings).toEqual([
      { id: 'wiki-heading-0', level: 2, text: 'Зачем этот релиз', index: 0 },
      { id: 'wiki-heading-1', level: 3, text: 'Детали & ссылки', index: 1 },
    ]);
    expect(shortWikiDate(null)).toBe('—');
  });
});

describe('DevIdeasView (#399) smoke', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listIdeasMock.mockResolvedValue({
      projectId: 10,
      projectName: 'AvaTeam',
      counts: { all: 1, discussing: 1, accepted: 0, postponed: 0, rejected: 0 },
      releases: [],
      canCreateEpic: true,
      items: [{
        id: 1,
        projectId: 10,
        title: 'Единый экспорт PDF',
        summary: 'Коротко',
        problem: 'Клиенты просят PDF',
        audience: 'Менеджеры',
        audienceNote: '',
        successCriteria: '50 экспортов в неделю',
        sourceLabel: 'От клиентов',
        estimateHint: 'M',
        status: 'discussing',
        decisionReason: null,
        decidedAt: null,
        decidedByName: null,
        createdBy: 1,
        createdByName: 'Иван',
        createdAt: '2026-04-19T10:00:00Z',
        updatedAt: '2026-04-20T10:00:00Z',
        votesTotal: 2,
        myOptionId: null,
        options: [{
          id: 11, label: 'А', title: 'Серверный рендер', details: '', estimateHint: '3 дн', votes: 2, percent: 100, votedByMe: false,
        }],
        commentsCount: 0,
        comments: [],
        epic: null,
        release: null,
      }],
    });
    toggleVoteMock.mockResolvedValue({ optionId: 11 });
  });

  it('показывает замысел, варианты и отправляет голос по клику', async () => {
    const el = await mountComp(DevIdeasView, { projectId: 10 });
    expect(el.textContent).toContain('Единый экспорт PDF');
    expect(el.textContent).toContain('Серверный рендер');
    el.querySelector<HTMLButtonElement>('[data-test="idea-option-11"]')?.click();
    await settle();
    expect(toggleVoteMock).toHaveBeenCalledWith(1, 11);
  });
});

describe('DevWikiReleasePage (#398) smoke', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    releasePageMock.mockResolvedValue({
      boardId: 101,
      releaseId: 3,
      productId: 10,
      productName: 'AvaTeam',
      title: '2.4.0 · Весенний релиз',
      version: '2.4.0',
      state: 'active',
      pageId: null,
      updatedAt: '2026-04-20T10:00:00Z',
      updatedByName: 'Иван',
      kpi: {
        percent: 60, closed: 3, total: 5, pointsDone: 8, pointsTotal: 13,
        endsOn: '2026-05-01', forecastDate: '2026-05-03', testVersion: '2.4.0-rc1',
        testVersionAt: '2026-04-20T09:00:00Z', testVersionKey: 'deploy:90',
      },
      goal: 'Выкатить новый раздел',
      groups: [{ epicId: 500, title: 'Эпик 1', subtitle: 'эпик релиза', closed: 3, total: 5, percent: 60 }],
      technicalChanges: 'Миграции',
      incidents: 'Без инцидентов',
      related: [
        { kind: 'release', title: 'Релиз 2.4.0', subtitle: 'сборка и задачи', boardId: 101 },
        { kind: 'version', title: 'Версия 2.4.0-rc1', subtitle: 'что на тесте', productId: 10, versionKey: 'deploy:90' },
      ],
    });
    ensureReleasePageMock.mockResolvedValue({ pageId: 321, created: true });
  });

  it('отрисовывает KPI, правую колонку и создаёт страницу при нажатии «Править»', async () => {
    const onOpenPage = vi.fn();
    const el = await mountComp(DevWikiReleasePage, {
      boardId: 101,
      projectName: 'AvaTeam',
      onOpenPage,
    });
    expect(el.textContent).toContain('2.4.0 · Весенний релиз');
    expect(el.textContent).toContain('8 из 13 очков');
    expect(el.querySelector('[data-test="wiki-right-rail"]')).not.toBeNull();

    el.querySelector<HTMLButtonElement>('[data-test="wiki-release-edit-btn"]')?.click();
    await settle();
    expect(ensureReleasePageMock).toHaveBeenCalledWith(101);
    expect(onOpenPage).toHaveBeenCalledWith(321, 'edit');
  });
});

describe('DevAgentRunView (#382) smoke', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getAgentRunMock.mockResolvedValue({
      run: {
        id: 42,
        projectId: 10,
        projectName: 'AvaTeam',
        agentUserId: 5,
        agentName: 'QA-агент',
        initiatorId: 7,
        initiatorName: 'Анна',
        title: 'Ночной прогон',
        versionLabel: '2.4.0',
        scopeSummary: 'Проверил вики и задачи',
        status: 'completed',
        screensChecked: 12,
        actionsCount: 80,
        duplicatesSkipped: 2,
        tokensUsed: 42000,
        durationSec: 240,
        recordingUrl: 'https://video.example/42',
        startedAt: '2026-04-20T10:00:00Z',
        finishedAt: '2026-04-20T10:04:00Z',
        counts: { total: 2, pending: 1, accepted: 0, rejected: 1, merged: 0 },
        findings: [
          {
            recordId: 101, key: 'ERP-101', title: 'Не открывается фильтр', stepNumber: 3,
            verdict: 'pending', intakeState: 'open', severity: 'P1', area: 'Задачи', labels: ['bug'],
            rejectCode: null, rejectLabel: null, rejectReason: null, duplicateOfId: null, duplicateOfKey: null,
            triagedByName: null, triagedAt: null, inBacklog: false,
          },
          {
            recordId: 102, key: 'ERP-102', title: 'Старый баг', stepNumber: 5,
            verdict: 'rejected', intakeState: 'rejected', severity: 'P2', area: null, labels: [],
            rejectCode: 'done', rejectLabel: 'уже сделано', rejectReason: 'Уже сделано', duplicateOfId: null, duplicateOfKey: null,
            triagedByName: 'Анна', triagedAt: '2026-04-20T10:10:00Z', inBacklog: false,
          },
        ],
        quality: {
          total: 2, pending: 1, accepted: 0, rejected: 1, merged: 0, acceptancePct: 0,
          rejectionReasons: [{ code: 'done', label: 'уже сделано', count: 1 }],
          advice: { title: 'Агент не видит закрытые задачи', body: 'Дайте доступ к закрытым задачам.' },
        },
      },
    });
    acceptIntakeMock.mockResolvedValue({ ok: true, recordId: 101, state: 'accepted' });
  });

  it('показывает находки, совет по настройке агента и принимает находку в один клик', async () => {
    const el = await mountComp(DevAgentRunView, { runId: 42 });
    expect(el.textContent).toContain('Ночной прогон');
    expect(el.textContent).toContain('Не открывается фильтр');
    expect(el.querySelector('[data-test="agent-run-advice"]')?.textContent).toContain('Агент не видит закрытые задачи');

    el.querySelector<HTMLButtonElement>('[data-test="agent-run-accept-101"]')?.click();
    await settle();
    expect(acceptIntakeMock).toHaveBeenCalledWith(101, {});
  });

  it('при приёме находки (поштучно и пачкой) передаёт доску проекта и колонку бэклога', async () => {
    const boards = [
      {
        id: 50,
        projectId: 10,
        projectName: 'AvaTeam',
        name: 'Основная доска',
        kind: 'standard',
        startsOn: null,
        endsOn: null,
        goal: null,
        moveOnStatus: false,
        position: 0,
        closedAt: null,
        cardCount: 0,
        columns: [
          { id: 500, name: 'В работе', color: null, position: 0, statusKey: 'in_progress', stage: 'active', wipLimit: null, wipMinutes: null },
          { id: 501, name: 'Бэклог', color: null, position: 1, statusKey: 'backlog', stage: 'backlog', wipLimit: null, wipMinutes: null },
        ],
      },
    ];
    const el = await mountComp(DevAgentRunView, { runId: 42, boards });

    el.querySelector<HTMLButtonElement>('[data-test="agent-run-accept-101"]')?.click();
    await settle();
    expect(acceptIntakeMock).toHaveBeenLastCalledWith(101, { boardId: 50, columnId: 501 });

    el.querySelector<HTMLButtonElement>('[data-test="agent-run-accept-all"]')?.click();
    await settle();
    expect(acceptIntakeMock).toHaveBeenLastCalledWith(101, { boardId: 50, columnId: 501 });
  });
});
