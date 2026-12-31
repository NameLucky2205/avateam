// Запросы типовых договоров — NDA и партнёрского (apps/api/src/contracts/routes.ts).
// Типы ответов — общие с сервером (packages/shared/src/contracts.ts): форма и
// сервер читают одно и то же правило о недействующей организации.

import type {
  ContractBankLookup, ContractCreateRequest, ContractCreateResult, ContractFormInfo, ContractKindKey,
  ContractPartyLookup, ContractRegisterPage,
} from '@avateam/shared';
import { req } from '../http';
import { i18n, t } from '@/i18n';

const DEADLINE_MSG = i18n('Сервер долго не отвечает. Повторите попытку.');
// Создание идёт в ЕГРЮЛ, справочник банков и собирает .docx — дольше обычного запроса.
const HEAVY_MSG = i18n('Договор создаётся дольше обычного. Проверьте реестр договоров через минуту, прежде чем повторять: номер мог быть уже выдан.');
const deadlineOpts = () => ({ timeoutMs: 30_000, timeoutMessage: t(DEADLINE_MSG) });
const heavyOpts = () => ({ timeoutMs: 90_000, timeoutMessage: t(HEAVY_MSG) });

export interface ContractRegisterQuery {
  kind?: ContractKindKey | null;
  status?: string | null;
  q?: string;
  limit?: number;
  offset?: number;
}

/**
 * Словесный код отказа сервера (`party_inactive`, `dadata_unavailable`…) и код
 * ответа: два разных 409 лечатся по-разному, и по тексту их не различить.
 */
export function failureOf(error: unknown): { status: number | null; code: string | null; message: string } {
  const e = error as { status?: unknown; code?: unknown; message?: unknown } | null;
  return {
    status: typeof e?.status === 'number' ? e.status : null,
    code: typeof e?.code === 'string' ? e.code : null,
    message: typeof e?.message === 'string' && e.message ? e.message : t('Не получилось. Повторите попытку.'),
  };
}

/** Имя файла для скачивания: в номере договора есть «/», в имени файла ему не место. */
export function contractFilename(kindLabel: string, number: string | null): string {
  const base = number ? `${kindLabel} № ${number}` : kindLabel;
  return `${base.replace(/[\\/:*?"<>|]+/g, '-')}.docx`;
}

export const contractsApi = {
  form(signal?: AbortSignal): Promise<ContractFormInfo> {
    return req('/api/contracts/form', { signal }, deadlineOpts());
  },
  /** Пустой список — организации нет в ЕГРЮЛ; несколько строк — подразделения, нужен КПП. */
  party(inn: string, kpp?: string | null, signal?: AbortSignal, counterpartyId?: number | null): Promise<ContractPartyLookup[]> {
    const params = new URLSearchParams({ inn });
    if (kpp) params.set('kpp', kpp);
    if (counterpartyId) params.set('counterpartyId', String(counterpartyId));
    return req(`/api/contracts/party?${params}`, { signal }, deadlineOpts());
  },
  bank(bic: string, signal?: AbortSignal): Promise<ContractBankLookup> {
    return req(`/api/contracts/bank?${new URLSearchParams({ bic })}`, { signal }, deadlineOpts());
  },
  create(body: ContractCreateRequest): Promise<ContractCreateResult> {
    return req('/api/contracts', { method: 'POST', body: JSON.stringify(body) }, heavyOpts());
  },
  list(query: ContractRegisterQuery = {}, signal?: AbortSignal): Promise<ContractRegisterPage> {
    const params = new URLSearchParams();
    if (query.kind) params.set('kind', query.kind);
    if (query.status) params.set('status', query.status);
    if (query.q?.trim()) params.set('q', query.q.trim());
    if (query.limit != null) params.set('limit', String(query.limit));
    if (query.offset) params.set('offset', String(query.offset));
    const tail = params.toString();
    return req(`/api/contracts${tail ? `?${tail}` : ''}`, { signal }, deadlineOpts());
  },
};
