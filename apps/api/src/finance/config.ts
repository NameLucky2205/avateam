function configuredId(raw: string | undefined): number | null {
  if (!raw || !/^[1-9]\d*$/.test(raw)) return null;
  const id = Number(raw);
  return Number.isSafeInteger(id) ? id : null;
}

export function financeAccessMode(): 'single_owner' | 'owners' {
  return (process.env.FINANCE_ACCESS_MODE ?? '').trim().toLowerCase() === 'owners'
    ? 'owners'
    : 'single_owner';
}

export function financeOwnerAccountId(): number | null {
  return configuredId(process.env.FINANCE_OWNER_ACCOUNT_ID);
}

function allowedFinanceLogins(): ReadonlySet<string> {
  const raw = (process.env.FINANCE_ALLOWED_LOGINS ?? '').trim();
  if (!raw) return new Set();
  return new Set(raw.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean));
}

interface FinanceActor {
  accountId: number;
  userId: number;
  role: string;
  login: string;
  isStaff: boolean;
}

/**
 * Доступ к управленческим финансам:
 * - По умолчанию (`single_owner`): одна персональная учётка `admin`/`owner`,
 *   привязанная к FINANCE_OWNER_ACCOUNT_ID + FINANCE_OWNER_USER_ID (при неполной настройке закрыто).
 * - В мультитенантном режиме (`FINANCE_ACCESS_MODE=owners`): любой активный сотрудник
 *   с ролью `owner` своего аккаунта (или логином из FINANCE_ALLOWED_LOGINS в роли owner/admin).
 */
export function canSeeFinance(actor: FinanceActor | undefined): boolean {
  if (!actor || actor.isStaff !== true) return false;
  if (financeAccessMode() === 'owners') {
    if (actor.role === 'owner') return true;
    if (actor.role === 'admin') {
      return allowedFinanceLogins().has(actor.login.trim().toLowerCase());
    }
    return false;
  }
  if (actor.role !== 'owner' || actor.login !== 'admin') return false;
  const account = financeOwnerAccountId();
  const user = configuredId(process.env.FINANCE_OWNER_USER_ID);
  return account !== null && user !== null && actor.accountId === account && actor.userId === user;
}
