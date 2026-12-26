import { describe, expect, it } from 'vitest';
import {
  isMeetingSql, NO_REPORT_FILTER, parseReportFilter, reportSliceCondition, reportSliceSql,
} from './report-slice.js';

describe('срез отчётов по коду и направлению (GitLab #361)', () => {
  it('без параметров — все задачи, запрос не меняется', () => {
    expect(parseReportFilter({})).toEqual(NO_REPORT_FILTER);
    expect(parseReportFilter({ slice: '', discipline: '' })).toEqual(NO_REPORT_FILTER);
    expect(reportSliceSql(NO_REPORT_FILTER)).toBe('');
    expect(reportSliceCondition(NO_REPORT_FILTER)).toBe('TRUE');
  });

  it('незнакомый срез и направление — ошибка, а не «все»', () => {
    expect(parseReportFilter({ slice: 'git' })).toEqual({ error: expect.stringContaining('all, code, nocode, unsorted') });
    expect(parseReportFilter({ discipline: 'бухгалтерия' })).toEqual({ error: expect.stringContaining('frontend') });
    expect(parseReportFilter({ slice: ['code'] })).toEqual(NO_REPORT_FILTER);
  });

  it('направление принимается и в написании из тегов', () => {
    expect(parseReportFilter({ slice: 'nocode', discipline: 'UX/UI' })).toEqual({ slice: 'nocode', discipline: 'design' });
  });

  it('«с кодом» — связь с кодом или кодовое направление; «без кода» — только без связи', () => {
    const code = reportSliceCondition({ slice: 'code', discipline: null });
    expect(code).toContain('git_links');
    expect(code).toContain("'frontend', 'backend', 'mobile', 'devops', 'qa'");
    expect(code).not.toContain("'design'");
    const nocode = reportSliceCondition({ slice: 'nocode', discipline: null });
    expect(nocode).toContain('NOT EXISTS (SELECT 1 FROM git_links');
    expect(nocode).toContain("'design', 'motion', 'management', 'content', 'docs'");
  });

  it('«не разобрано» — дополнение двух других срезов', () => {
    const unsorted = reportSliceCondition({ slice: 'unsorted', discipline: null });
    expect(unsorted).toBe(`(NOT ${reportSliceCondition({ slice: 'code', discipline: null })} AND NOT ${reportSliceCondition({ slice: 'nocode', discipline: null })})`);
  });

  it('направление добавляется к срезу; псевдоним таблицы подставляется', () => {
    const sql = reportSliceSql({ slice: 'code', discipline: 'backend' }, 't');
    expect(sql.startsWith('AND ')).toBe(true);
    expect(sql).toContain("t.data->>'discipline'");
    expect(sql).toContain("= 'backend'");
    expect(sql).not.toContain('r.data');
    expect(isMeetingSql('t')).toBe("COALESCE(t.data->>'_weeekType', '') IN ('meet', 'call')");
  });
});
