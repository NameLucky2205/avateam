import { describe, expect, it } from 'vitest';
import type { IntakeItem } from '../api';
import { agentSummary, gitlabStateText, matchesReason, reasonOptions, reasonShares, rejectView, restoreEffect } from './intake-rejected';

const item = (over: Partial<IntakeItem> = {}): IntakeItem => ({
  id: 1, authorId: 2, authorKind: 'person', gitIssueIid: 7, gitIssueUrl: 'https://gitlab.test/7',
  rejectReason: 'Мало данных: нет шагов', rejectCode: 'no_data', gitlabClosed: true, gitlabState: 'closed', ...over,
} as IntakeItem);
const on = { available: true, reason: null };
const off = { available: false, reason: 'на сервере не настроен доступ к GitLab' };

describe('отклонённые задачи', () => {
  it('прежнее отклонение своими словами: текст не теряется, в частую причину не идёт', () => {
    const old = item({ rejectCode: null, rejectReason: 'Не по плану релиза' });
    expect(rejectView(old)).toEqual({ label: 'Другая причина', note: 'Не по плану релиза' });
    expect(rejectView(item())).toEqual({ label: 'Мало данных', note: 'нет шагов' });
    expect(reasonOptions([old, item()]).map((o) => o.label)).toEqual(['Причины: все', 'Мало данных', 'Другая причина']);
    expect(matchesReason(old, 'other')).toBe(true);

    const stat = { triaged: 10, accepted: 3, rejected: 6, reasons: { done: 1, no_data: 2 } };
    expect(reasonShares(stat).map((r) => [r.key, r.count, r.pct])).toEqual([['no_data', 2, 33], ['done', 1, 17], ['other', 3, 50]]);
    expect(agentSummary(stat)).toBe('принимают 30 % · чаще всего: мало данных — 33 %');
    expect(agentSummary(undefined)).toBe('');
  });

  it('возврат обещает открыть GitLab, только если его закрывала ERP и доступ есть', () => {
    expect(restoreEffect(item(), on, 5).title).toContain('откроется в GitLab');
    expect(restoreEffect(item(), off, 5)).toEqual({
      title: 'Задача вернётся в «Разбор»',
      details: expect.stringContaining('останется закрытой: на сервере не настроен доступ к GitLab'),
    });
    expect(restoreEffect(item({ gitlabClosed: false }), on, 5).details).toContain('закрыли не из ERP');
    expect(restoreEffect(item(), on, 2).details).not.toContain('Автор получит');
    expect(gitlabStateText(item({ gitlabClosed: false, gitlabState: 'opened' }))).toBe('осталась открытой');
    expect(gitlabStateText(item({ gitIssueIid: null, gitIssueUrl: null }))).toBe('связанной задачи нет');
  });
});
