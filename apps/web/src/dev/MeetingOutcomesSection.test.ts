// @vitest-environment happy-dom
// Повестка, решения и поручения совещаний + сводка проекта (#436).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import MeetingOutcomesSection from './MeetingOutcomesSection.vue';

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  projectItems: vi.fn(),
  createAgenda: vi.fn(),
  deleteAgenda: vi.fn(),
  createOutcome: vi.fn(),
  deleteOutcome: vi.fn(),
  promoteToTask: vi.fn(),
  promoteToDecision: vi.fn(),
  overview: vi.fn(),
}));

vi.mock('../api', () => ({
  api: {
    meetingOutcomes: {
      list: mocks.list,
      projectItems: mocks.projectItems,
      createAgenda: mocks.createAgenda,
      deleteAgenda: mocks.deleteAgenda,
      createOutcome: mocks.createOutcome,
      deleteOutcome: mocks.deleteOutcome,
      promoteToTask: mocks.promoteToTask,
      promoteToDecision: mocks.promoteToDecision,
    },
    devProjects: {
      overview: mocks.overview,
    },
  },
}));
vi.mock('@/components/ui/sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

let app: App | undefined;
let host: HTMLDivElement;

const flush = async () => {
  for (let i = 0; i < 4; i += 1) {
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();
  }
};

const sampleBundle = {
  meetingRecordId: 500,
  agendaItems: [
    {
      id: 1, meetingRecordId: 500, domain: 'project' as const, projectId: 42, projectName: 'Team ERP',
      title: 'Релиз 2.5', notes: 'Готовность миграций', position: 0, createdAt: '2026-12-15T10:00:00.000Z',
    },
    {
      id: 2, meetingRecordId: 500, domain: 'sales' as const, projectId: null, projectName: null,
      title: 'Пилот клиента', notes: '', position: 0, createdAt: '2026-12-15T10:05:00.000Z',
    },
  ],
  groupedAgenda: {
    project: [
      {
        id: 1, meetingRecordId: 500, domain: 'project' as const, projectId: 42, projectName: 'Team ERP',
        title: 'Релиз 2.5', notes: 'Готовность миграций', position: 0, createdAt: '2026-12-15T10:00:00.000Z',
      },
    ],
    sales: [
      {
        id: 2, meetingRecordId: 500, domain: 'sales' as const, projectId: null, projectName: null,
        title: 'Пилот клиента', notes: '', position: 0, createdAt: '2026-12-15T10:05:00.000Z',
      },
    ],
    support: [],
  },
  outcomes: [
    {
      id: 10, meetingRecordId: 500, agendaItemId: 1, domain: 'project' as const, kind: 'action_item' as const,
      projectId: 42, projectName: 'Team ERP', title: 'Настроить CI для миграций', assigneeId: 7,
      assigneeName: 'Антон', dueAt: null, createdRecordId: null, createdRecord: null,
      createdDecisionId: null, createdDecision: null, createdBy: 7, createdByName: 'Антон',
      createdAt: '2026-12-15T10:30:00.000Z',
    },
    {
      id: 11, meetingRecordId: 500, agendaItemId: 1, domain: 'project' as const, kind: 'decision' as const,
      projectId: 42, projectName: 'Team ERP', title: 'Оставляем единый репозиторий', assigneeId: null,
      assigneeName: null, dueAt: null, createdRecordId: null, createdRecord: null,
      createdDecisionId: null, createdDecision: null, createdBy: 7, createdByName: 'Антон',
      createdAt: '2026-12-15T10:35:00.000Z',
    },
  ],
  canManage: true,
  canPromoteTask: true,
  canPromoteDecision: true,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.overview.mockResolvedValue({ projects: [{ id: 42, title: 'Team ERP', finished: false }] });
  mocks.list.mockResolvedValue(sampleBundle);
  mocks.promoteToTask.mockResolvedValue({ outcome: sampleBundle.outcomes[0], taskId: 777, alreadyCreated: false });
  mocks.promoteToDecision.mockResolvedValue({ outcome: sampleBundle.outcomes[1], decisionId: 88, decision: null, alreadyCreated: false });
  mocks.projectItems.mockResolvedValue({
    projectId: 42,
    agendaItems: sampleBundle.groupedAgenda.project,
    actionItems: [sampleBundle.outcomes[0]],
    decisions: [sampleBundle.outcomes[1]],
    canPromoteTask: true,
    canPromoteDecision: true,
  });
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  host?.remove();
  document.body.innerHTML = '';
});

describe('MeetingOutcomesSection (#436)', () => {
  it('в режиме совещания группирует повестку и переносит поручение в задачу / решение в ADR', async () => {
    host = document.createElement('div');
    document.body.append(host);
    app = createApp({
      render: () => h(MeetingOutcomesSection, { meetingId: 500 }),
    });
    app.mount(host);
    await flush();

    expect(host.querySelector('[data-test="meeting-agenda-item-1"]')!.textContent).toContain('Релиз 2.5');
    host.querySelector<HTMLButtonElement>('[data-test="meeting-domain-sales"]')!.click();
    await nextTick();
    expect(host.querySelector('[data-test="meeting-agenda-item-2"]')!.textContent).toContain('Пилот клиента');

    host.querySelector<HTMLButtonElement>('[data-test="meeting-outcome-promote-task-10"]')!.click();
    await flush();
    expect(mocks.promoteToTask).toHaveBeenCalledWith(10);

    host.querySelector<HTMLButtonElement>('[data-test="meeting-outcome-promote-decision-11"]')!.click();
    await flush();
    expect(mocks.promoteToDecision).toHaveBeenCalledWith(11);
  });

  it('в режиме проекта показывает только материалы выбранного проекта', async () => {
    host = document.createElement('div');
    document.body.append(host);
    app = createApp({
      render: () => h(MeetingOutcomesSection, { projectId: 42 }),
    });
    app.mount(host);
    await flush();

    expect(mocks.projectItems).toHaveBeenCalledWith(42);
    const box = host.querySelector('[data-test="project-meeting-items"]')!;
    expect(box.textContent).toContain('Настроить CI для миграций');

    host.querySelector<HTMLButtonElement>('[data-test="project-meeting-tab-decisions"]')!.click();
    await nextTick();
    expect(box.textContent).toContain('Оставляем единый репозиторий');
  });
});
