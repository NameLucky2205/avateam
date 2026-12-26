// Запросы типовых договоров — NDA и партнёрского (apps/api/src/contracts/routes.ts).
// Типы ответов — общие с сервером (packages/shared/src/contracts.ts): форма и
// сервер читают одно и то же правило о недействующей организации.

import type {
  ContractBankLookup, ContractCreateRequest, ContractCreateResult, ContractFormInfo, ContractKindKey,
  ContractPartyLookup, ContractRegisterPage,
} from '@avateam/shared';
import { req } from '../http';

const DEADLINE = { timeoutMs: 30_000, timeoutMessage: 'Сервер долго не отвечает. Повторите попытку.' };
// Создание идёт в ЕГРЮЛ, справочник банков и собирает .docx — дольше обычного запроса.
const HEAVY = { timeoutMs: 90_000, timeoutMessage: 'Договор создаётся дольше обычного. Проверьте реестр договоров через минуту, прежде чем повторять: номер мог быть уже выдан.' };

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
    message: typeof e?.message === 'string' && e.message ? e.message : 'Не получилось. Повторите попытку.',
  };
}

/** Имя файла для скачивания: в номере договора есть «/», в имени файла ему не место. */
export function contractFilename(kindLabel: string, number: string | null): string {
  const base = number ? `${kindLabel} № ${number}` : kindLabel;
  return `${base.replace(/[\\/:*?"<>|]+/g, '-')}.docx`;
}

export const contractsApi = {
  form(signal?: AbortSignal): Promise<ContractFormInfo> {
    return req('/api/contracts/form', { signal }, DEADLINE);
  },
  /** Пустой список — организации нет в ЕГРЮЛ; несколько строк — подразделения, нужен КПП. */
  party(inn: string, kpp?: string | null, signal?: AbortSignal): Promise<ContractPartyLookup[]> {
    const params = new URLSearchParams({ inn });
    if (kpp) params.set('kpp', kpp);
    return req(`/api/contracts/party?${params}`, { signal }, DEADLINE);
  },
  bank(bic: string, signal?: AbortSignal): Promise<ContractBankLookup> {
    return req(`/api/contracts/bank?${new URLSearchParams({ bic })}`, { signal }, DEADLINE);
  },
  create(body: ContractCreateRequest): Promise<ContractCreateResult> {
    return req('/api/contracts', { method: 'POST', body: JSON.stringify(body) }, HEAVY);
  },
  list(query: ContractRegisterQuery = {}, signal?: AbortSignal): Promise<ContractRegisterPage> {
    const params = new URLSearchParams();
    if (query.kind) params.set('kind', query.kind);
    if (query.status) params.set('status', query.status);
    if (query.q?.trim()) params.set('q', query.q.trim());
    if (query.limit != null) params.set('limit', String(query.limit));
    if (query.offset) params.set('offset', String(query.offset));
    const tail = params.toString();
    return req(`/api/contracts${tail ? `?${tail}` : ''}`, { signal }, DEADLINE);
  },
};
