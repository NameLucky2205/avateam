import { t } from '@/i18n';
// Клиентская проверка допустимости смены статуса по графу переходов типа объекта (#244).
// Повторяет правило сервера (apps/api/src/records/status.ts):
//   - пустой граф → разрешены любые переходы;
//   - тот же статус → разрешён;
//   - конкретное правило (fromStatusKey) имеет приоритет над wildcard (fromStatusKey = null);
//   - флаг `allowed` учитывает гвард allowed_roles для роли текущего пользователя.

export interface StatusTransitionRule {
  id?: number;
  fromStatusKey: string | null;
  toStatusKey: string;
  requireComment: boolean;
  allowedRoles: string[] | null;
  allowed: boolean;
}

export interface StatusTransitionCheck {
  allowed: boolean;
  requireComment: boolean;
  reason?: 'process' | 'role';
}

export function checkStatusTransition(
  transitions: ReadonlyArray<StatusTransitionRule>,
  fromKey: string | null | undefined,
  toKey: string,
): StatusTransitionCheck {
  if (transitions.length === 0) {
    return { allowed: true, requireComment: false };
  }
  if (fromKey != null && fromKey === toKey) {
    return { allowed: true, requireComment: false };
  }

  let specific: StatusTransitionRule | undefined;
  let wildcard: StatusTransitionRule | undefined;
  for (const rule of transitions) {
    if (rule.toStatusKey !== toKey) continue;
    if (fromKey != null && rule.fromStatusKey === fromKey) {
      specific = rule;
      break;
    }
    if (rule.fromStatusKey === null && !wildcard) {
      wildcard = rule;
    }
  }

  const matched = specific ?? wildcard;
  if (!matched) {
    return { allowed: false, requireComment: false, reason: 'process' };
  }
  if (!matched.allowed) {
    return { allowed: false, requireComment: false, reason: 'role' };
  }
  return { allowed: true, requireComment: Boolean(matched.requireComment) };
}

export function forbiddenTransitionMessage(
  fromLabel: string,
  toLabel: string,
  reason?: 'process' | 'role',
): string {
  if (reason === 'role') {
    return t('Переход из «{v0}» в «{v1}» недоступен вашей роли', { v0: fromLabel, v1: toLabel });
  }
  return t('Переход из «{v0}» в «{v1}» запрещён правилами процесса', { v0: fromLabel, v1: toLabel });
}
