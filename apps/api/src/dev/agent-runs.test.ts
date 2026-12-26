// Тесты чистых правил и сервиса объекта «Прогон агента» (GitLab #382).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  evaluateAgentRunQuality,
  rejectCodeLabel,
  sanitizeRecordingUrl,
  verdictOfIntakeState,
} from './agent-runs-rules.js';
import type { Viewer } from '../records.js';

const {
  poolQueryMock,
  txMock,
  accountIdMock,
  canMock,
  assertMayChangeTaskMock,
  hiddenProjectRecordIdsMock,
  visibleProjectTitlesMock,
  visibleProjectsAmongMock,
  projectKeysOfRecordsMock,
} = vi.hoisted(() => ({
  poolQueryMock: vi.fn(),
  txMock: vi.fn(),
  accountIdMock: vi.fn(async () => 1),
  canMock: vi.fn(async () => true),
  assertMayChangeTaskMock: vi.fn(async () => {}),
  hiddenProjectRecordIdsMock: vi.fn(async () => [] as number[]),
  visibleProjectTitlesMock: vi.fn(async () => new Map<number, string>([[10, 'AvaTeam']])),
  visibleProjectsAmongMock: vi.fn(async () => new Set<number>([10])),
  projectKeysOfRecordsMock: vi.fn(async () => new Map<number, string>([[100, 'ERP'], [200, 'ERP']])),
}));

vi.mock('../db.js', () => ({
  pool: { query: poolQueryMock },
  tx: txMock,
}));
vi.mock('../metamodel.js', () => ({
  accountId: accountIdMock,
}));
vi.mock('../permission-context.js', () => ({
  runWithActorPermissions: async <T>(_userId: number, fn: () => Promise<T>): Promise<T> => fn(),
}));
vi.mock('../permissions.js', () => ({
  can: canMock,
  visibleDataSql: (_role: string, _ot: string, _key: string, expr: string) => expr,
}));
vi.mock('../records.js', () => ({
  assertMayChangeTask: assertMayChangeTaskMock,
  recordReadScopeSql: () => '',
}));
vi.mock('./project-access.js', () => ({
  hiddenProjectRecordIds: hiddenProjectRecordIdsMock,
  readScopeForRecords: async () => ({}),
  readScopeOf: async () => ({}),
}));
vi.mock('./project-key.js', () => ({
  projectKeysOfRecords: projectKeysOfRecordsMock,
  taskKeyFormatter: (map: Map<number, string>) => (id: number) => `${map.get(id) ?? 'AVA'}-${id}`,
}));
vi.mock('./visible-projects.js', () => ({
  visibleProjectTitles: visibleProjectTitlesMock,
  visibleProjectsAmong: visibleProjectsAmongMock,
}));

import { attachAgentRunItems, createAgentRun, getAgentRun, listAgentRuns, updateAgentRun } from './agent-runs.js';

const STAFF: Viewer = { userId: 7, role: 'member', isStaff: true };
const EXTERNAL: Viewer = { userId: 8, role: 'member', isStaff: false };

describe('agent-runs-rules (чистые правила прогона агента)', () => {
  it('переводит канонические и прежние коды отклонения в русские подписи', () => {
    expect(rejectCodeLabel('done')).toBe('уже сделано');
    expect(rejectCodeLabel('by_design')).toBe('не баг — так задумано');
    expect(rejectCodeLabel('not_reproduced')).toBe('не воспроизводится');
    expect(rejectCodeLabel('duplicate')).toBe('дубль другой задачи');
    expect(rejectCodeLabel('wont_do')).toBe('не будем делать');
    expect(rejectCodeLabel('no_data')).toBe('мало данных');
    expect(rejectCodeLabel(null)).toBe('другая причина');
  });

  it('раскладывает состояния разбора по вердиктам прогона', () => {
    expect(verdictOfIntakeState('accepted')).toBe('accepted');
    expect(verdictOfIntakeState('rejected')).toBe('rejected');
    expect(verdictOfIntakeState('duplicate')).toBe('merged');
    expect(verdictOfIntakeState('open')).toBe('pending');
    expect(verdictOfIntakeState('snoozed')).toBe('pending');
    expect(verdictOfIntakeState(null)).toBe('pending');
  });

  it('принимает только http/https ссылки на запись и режет опасные схемы', () => {
    expect(sanitizeRecordingUrl('https://video.example.com/runs/42')).toBe('https://video.example.com/runs/42');
    expect(sanitizeRecordingUrl('http://localhost:8080/run.mp4')).toBe('http://localhost:8080/run.mp4');
    expect(sanitizeRecordingUrl('javascript:alert(1)')).toBeNull();
    expect(sanitizeRecordingUrl('data:text/html,boom')).toBeNull();
    expect(sanitizeRecordingUrl('ftp://host/file')).toBeNull();
    expect(sanitizeRecordingUrl(`https://example.com/${'a'.repeat(1000)}`)).toBeNull();
  });

  it('вырабатывает точный совет «Что поправить у агента» для каждого паттерна ошибок', () => {
    const doneAdvice = evaluateAgentRunQuality([
      { verdict: 'accepted', rejectCode: null },
      { verdict: 'rejected', rejectCode: 'done' },
      { verdict: 'rejected', rejectCode: 'done' },
    ]);
    expect(doneAdvice.acceptancePct).toBe(33);
    expect(doneAdvice.advice?.title).toContain('закрытые задачи');

    const dupAdvice = evaluateAgentRunQuality([
      { verdict: 'accepted', rejectCode: null },
      { verdict: 'merged', rejectCode: null },
      { verdict: 'rejected', rejectCode: 'duplicate' },
    ]);
    expect(dupAdvice.advice?.title).toContain('дубли');

    const falsePosAdvice = evaluateAgentRunQuality([
      { verdict: 'accepted', rejectCode: null },
      { verdict: 'rejected', rejectCode: 'by_design' },
      { verdict: 'rejected', rejectCode: 'by_design' },
    ]);
    expect(falsePosAdvice.advice?.title).toContain('ложных срабатываний');

    const reproAdvice = evaluateAgentRunQuality([
      { verdict: 'accepted', rejectCode: null },
      { verdict: 'rejected', rejectCode: 'not_reproduced' },
      { verdict: 'rejected', rejectCode: 'no_data' },
    ]);
    expect(reproAdvice.advice?.title).toContain('воспроизведения');
  });
});

describe('agent-runs service (доступ, изоляция арендатора, видимость дублей и пакетная привязка)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    canMock.mockResolvedValue(true);
    assertMayChangeTaskMock.mockResolvedValue(undefined);
    hiddenProjectRecordIdsMock.mockResolvedValue([]);
    visibleProjectTitlesMock.mockResolvedValue(new Map([[10, 'AvaTeam']]));
    visibleProjectsAmongMock.mockResolvedValue(new Set([10]));
  });

  it('не пускает внешних контактов (isStaff === false)', async () => {
    await expect(listAgentRuns(EXTERNAL)).rejects.toMatchObject({ status: 403 });
    await expect(getAgentRun(1, EXTERNAL)).rejects.toMatchObject({ status: 403 });
    await expect(createAgentRun({ title: 'Ночной прогон' }, EXTERNAL)).rejects.toMatchObject({ status: 403 });
  });

  it('возвращает пустой список для пустого product scope (projectIds: []) без запроса всех прогонов', async () => {
    const res = await listAgentRuns(STAFF, { projectIds: [] });
    expect(res).toEqual({ items: [] });
    expect(poolQueryMock).not.toHaveBeenCalled();
  });

  it('отклоняет чужого/несуществующего agentUserId с 400 (защита от 500 FK и cross-tenant oracle)', async () => {
    poolQueryMock.mockResolvedValueOnce({ rows: [] });
    await expect(
      createAgentRun({ projectId: 10, agentUserId: 999999, title: 'Прогон' }, STAFF),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('отклоняет опасную ссылку и пустое название при обновлении с 400', async () => {
    await expect(
      createAgentRun({ projectId: 10, title: 'Прогон', recordingUrl: 'javascript:alert(1)' }, STAFF),
    ).rejects.toMatchObject({ status: 400 });

    poolQueryMock.mockResolvedValueOnce({ rows: [{ project_id: '10', initiator_id: '7', agent_user_id: '5' }] });
    await expect(updateAgentRun(42, { title: '   ' }, STAFF)).rejects.toMatchObject({ status: 400 });
  });

  it('привязывает задачи пакетно одним запросом unnest вместо N+1 цикла', async () => {
    poolQueryMock
      .mockResolvedValueOnce({ rows: [{ project_id: '10', initiator_id: '7', agent_user_id: '5' }] })
      .mockResolvedValueOnce({ rows: [{ id: '100' }, { id: '200' }] })
      .mockResolvedValueOnce({ rowCount: 2, rows: [] });

    const res = await attachAgentRunItems(42, [{ recordId: 100, stepNumber: 1 }, { recordId: 200, stepNumber: 2 }], STAFF);
    expect(res).toEqual({ attached: 2 });
    expect(poolQueryMock.mock.calls[2]?.[0]).toContain('unnest($3::bigint[], $4::int[])');
  });

  it('скрывает ключ оригинала дубля, если оригинальная задача недоступна зрителю', async () => {
    poolQueryMock
      .mockResolvedValueOnce({
        rows: [{
          id: '42',
          project_id: '10',
          project_name: 'AvaTeam',
          agent_user_id: '5',
          agent_name: 'QA-агент',
          initiator_id: '7',
          initiator_name: 'Анна',
          title: 'Ночной прогон',
          version_label: '2.4.0',
          scope_summary: 'Проверил формы',
          status: 'completed',
          screens_checked: 12,
          actions_count: 85,
          duplicates_skipped: 1,
          tokens_used: 48000,
          duration_sec: 180,
          recording_url: 'https://video.example/42',
          started_at: new Date('2026-04-20T10:00:00Z'),
          finished_at: new Date('2026-04-20T10:03:00Z'),
        }],
      })
      .mockResolvedValueOnce({
        rows: [{
          record_id: '100',
          title: 'Сломалась кнопка',
          step_number: 4,
          intake_state: 'duplicate',
          severity: 'P1',
          area: 'Вики',
          labels: ['bug'],
          reject_code: null,
          reject_reason: null,
          duplicate_of_id: '999',
          triaged_by_name: 'Анна',
          triaged_at: new Date('2026-04-20T10:15:00Z'),
          in_backlog: false,
        }],
      })
      .mockResolvedValueOnce({ rows: [] });

    const detail = await getAgentRun(42, STAFF);
    expect(detail).not.toBeNull();
    expect(detail!.findings).toHaveLength(1);
    expect(detail!.findings[0]!.verdict).toBe('merged');
    expect(detail!.findings[0]!.duplicateOfId).toBeNull();
    expect(detail!.findings[0]!.duplicateOfKey).toBeNull();
  });

  it('возвращает null, если проект прогона скрыт от пользователя', async () => {
    poolQueryMock.mockResolvedValueOnce({
      rows: [{
        id: '42', project_id: '99', project_name: 'Secret', agent_user_id: null, agent_name: null,
        initiator_id: null, initiator_name: null, title: 'Секрет', version_label: '', scope_summary: '',
        status: 'completed', screens_checked: 0, actions_count: 0, duplicates_skipped: 0, tokens_used: 0,
        duration_sec: null, recording_url: null, started_at: new Date(), finished_at: null,
      }],
    });
    visibleProjectsAmongMock.mockResolvedValueOnce(new Set());
    expect(await getAgentRun(42, STAFF)).toBeNull();
  });
});
