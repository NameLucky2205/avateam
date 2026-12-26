import { recordReadScopeSql, type Viewer } from './records/scope.js';
import { assigneeAtSql } from './overview-asof.js';
import type { OverviewScope } from './overview.js';

/**
 * SQL-условие скоупа для агрегатов overview. Дописывает в params нужные значения
 * и возвращает фрагмент вида ` AND (...)` (или ''). Алиас таблицы records — 'r'.
 *
 *   scope='mine' → автор ИЛИ исполнитель = viewer (независимо от роли);
 *   scope='team' → r.team_id = teamId (если teamId задан);
 * Срез добавляется поверх прав чтения: «Мои» и «Команда» не должны раскрывать
 * задачи личного проекта через счётчики или ближайшие сроки.
 */
export function overviewScopeSql(
  viewer: Viewer,
  opts: { scope: OverviewScope; teamId?: number },
  params: unknown[],
  /** $-параметр момента: участник — тот, кто был на записи тогда (GitLab #47). */
  atParam?: string
): string {
  const access = recordReadScopeSql(viewer, params);
  if (opts.scope === 'mine') {
    params.push(viewer.userId);
    const idx = params.length;
    if (atParam) {
      return `${access} AND (r.author_id = $${idx}::bigint OR ${assigneeAtSql(`$${idx}`, atParam, null)})`;
    }
    return `${access} AND (r.author_id = $${idx}
                  OR EXISTS (SELECT 1 FROM record_assignees ra
                              WHERE ra.record_id = r.id AND ra.user_id = $${idx}))`;
  }

  if (opts.scope === 'team') {
    if (opts.teamId != null) {
      params.push(opts.teamId);
      return `${access} AND r.team_id = $${params.length}`;
    }
    /*
     * Команда не выбрана — берём команды самого пользователя.
     *
     * Раньше срез «Команда» без выбранной команды падал на общую видимость и
     * совпадал со «Всеми»: переключатель показывал одни и те же числа в двух
     * положениях из трёх.
     */
    params.push(viewer.userId);
    return `${access} AND r.team_id IN (SELECT team_id FROM team_members WHERE user_id = $${params.length})`;
  }

  return access;
}
