// Чистые правила объекта и экрана «Прогон агента» (GitLab #382, Figma 422:1813).
// Без обращений к БД — проверяются модульными тестами.

import { rejectReasonByKey } from '@avateam/shared';

export type AgentRunStatus = 'running' | 'completed' | 'failed' | 'cancelled';
export type AgentRunItemVerdict = 'pending' | 'accepted' | 'rejected' | 'merged';

export interface AgentRunQuality {
  total: number;
  pending: number;
  accepted: number;
  rejected: number;
  merged: number;
  acceptancePct: number | null;
  rejectionReasons: Array<{ code: string; label: string; count: number }>;
  advice: { title: string; body: string } | null;
}

const REJECT_CODE_LABELS: Readonly<Record<string, string>> = {
  done: 'уже сделано',
  already_done: 'уже сделано',
  already_fixed: 'уже сделано',
  by_design: 'не баг — так задумано',
  not_a_bug: 'не баг',
  not_bug: 'не баг',
  wont_do: 'не будем делать',
  out_of_scope: 'не в планах',
  wont_fix: 'не делаем',
  not_reproduced: 'не воспроизводится',
  cannot_reproduce: 'не воспроизводится',
  not_reproduce: 'не воспроизводится',
  duplicate: 'дубль другой задачи',
  no_data: 'мало данных',
  unclear: 'недостаточно данных',
  other: 'другая причина',
};

export function rejectCodeLabel(code: string | null | undefined): string {
  if (!code) return 'другая причина';
  const key = code.trim().toLowerCase();
  if (REJECT_CODE_LABELS[key]) return REJECT_CODE_LABELS[key];
  const canonical = rejectReasonByKey(key);
  return canonical ? canonical.label.toLowerCase() : code.trim();
}

export function verdictOfIntakeState(state: string | null | undefined): AgentRunItemVerdict {
  if (state === 'accepted') return 'accepted';
  if (state === 'rejected') return 'rejected';
  if (state === 'duplicate') return 'merged';
  return 'pending';
}

/** Принимает только безопасные http(s)-ссылки на запись прогона. */
export function sanitizeRecordingUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 1000) return null;
  if (!/^https?:\/\/\S+$/i.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

/** Считает сводку качества прогона и автоматический совет «Что поправить у агента». */
export function evaluateAgentRunQuality(
  items: ReadonlyArray<{ verdict: AgentRunItemVerdict; rejectCode: string | null }>,
): AgentRunQuality {
  let pending = 0;
  let accepted = 0;
  let rejected = 0;
  let merged = 0;
  const reasonMap = new Map<string, number>();

  for (const item of items) {
    if (item.verdict === 'accepted') accepted += 1;
    else if (item.verdict === 'merged') merged += 1;
    else if (item.verdict === 'rejected') {
      rejected += 1;
      const code = (item.rejectCode ?? 'other').trim().toLowerCase() || 'other';
      reasonMap.set(code, (reasonMap.get(code) ?? 0) + 1);
    } else {
      pending += 1;
    }
  }

  const total = items.length;
  const acceptancePct = total > 0 ? Math.round((accepted / total) * 100) : null;
  const rejectionReasons = [...reasonMap.entries()]
    .map(([code, count]) => ({ code, label: rejectCodeLabel(code), count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, 'ru'));

  let advice: { title: string; body: string } | null = null;
  const alreadyDoneCount = (reasonMap.get('done') ?? 0) + (reasonMap.get('already_done') ?? 0) + (reasonMap.get('already_fixed') ?? 0);
  const notBugCount = (reasonMap.get('by_design') ?? 0) + (reasonMap.get('not_a_bug') ?? 0) + (reasonMap.get('not_bug') ?? 0);
  const cannotReproCount = (reasonMap.get('not_reproduced') ?? 0) + (reasonMap.get('cannot_reproduce') ?? 0) + (reasonMap.get('not_reproduce') ?? 0);
  const dupCount = merged + (reasonMap.get('duplicate') ?? 0);
  const noDataCount = (reasonMap.get('no_data') ?? 0) + (reasonMap.get('unclear') ?? 0);

  if (alreadyDoneCount >= 2 || (rejected > 0 && alreadyDoneCount >= Math.ceil(rejected * 0.5))) {
    advice = {
      title: 'Агент не видит закрытые задачи',
      body: `${alreadyDoneCount} из ${rejected} отклонённых уже были сделаны. Дайте агенту доступ к закрытым задачам проекта и списку последних правок.`,
    };
  } else if (dupCount >= 2 || (total >= 3 && dupCount >= Math.ceil(total * 0.3))) {
    advice = {
      title: 'Агент заводит дубли уже открытых задач',
      body: `${dupCount} находок оказались дублями существующих задач. Включите поиск по открытым задачам проекта перед созданием новой карточки.`,
    };
  } else if (notBugCount >= 2) {
    advice = {
      title: 'Слишком много ложных срабатываний',
      body: `${notBugCount} из ${rejected} отклонённых отмечены как «не баг». Уточните в инструкции агента ожидаемое поведение экрана.`,
    };
  } else if (cannotReproCount + noDataCount >= 2) {
    advice = {
      title: 'Не хватает шагов воспроизведения',
      body: `${cannotReproCount + noDataCount} находок не удалось воспроизвести или не хватило данных. Попросите агента прикладывать URL, роль пользователя и скриншот шага.`,
    };
  }

  return {
    total,
    pending,
    accepted,
    rejected,
    merged,
    acceptancePct,
    rejectionReasons,
    advice,
  };
}
