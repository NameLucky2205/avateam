// РТК отдаёт уточнение звонка и справочник абонентов отдельными read-only методами.
// Корень Минцифры доверен только этому клиенту и фиксированному хосту РТК:
// глобальное доверие TLS и проверка имени сервера не меняются.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { Agent, request } from 'node:https';
import { rootCertificates } from 'node:tls';
import { MAX_RECORDING_BYTES, trustedRecordingUrl } from './call-recording-rules.js';
import { t } from '@avateam/shared';

export interface RostelecomApiConfig { clientId: string; signingKey: string; domain: string }
export interface ProviderLogStep { elapsedSeconds: number; code: string; value: string }
export interface ProviderUser { extension: string; login: string; displayName: string; email: string | null }
export interface ProviderDirectory { users: ProviderUser[]; groups: Array<{ extension: string; name: string }> }
export interface ProviderAnswerer {
  extension: string | null; sipUri: string | null; displayName: string | null;
  employeeId: number | null; employeeName: string | null;
}
export interface ProviderCallFacts {
  outcome: 'answered' | 'missed' | 'not_answered' | 'unknown';
  outcomeSource: 'call_info'; answerEvidence: 'operator' | 'pbx' | 'unknown';
  durationSeconds: number | null; startedAt: string | null;
  requestedNumber: string | null; originatingNumber: string | null;
  answeredBy: ProviderAnswerer | null; voicemail: boolean; recordingAvailable: boolean;
  ivrSelection: null; ivrSelectionAvailable: false;
  providerLog: ProviderLogStep[]; providerLogTruncated: boolean;
  directoryError?: string;
}
export interface ApiTransportAnswer { status: number; text: string }
export type ApiTransport = (url: string, init: { method: string; headers: Record<string, string>; body: string }, signal: AbortSignal) => Promise<ApiTransportAnswer>;
interface ClientOptions { transport?: ApiTransport; timeoutMs?: number }

const API_BASE = 'https://api.cloudpbx.rt.ru/';
const API_METHODS = ['call_info', 'users_info', 'get_record', 'call_back'] as const;
type ApiMethod = typeof API_METHODS[number];
const MAX_BYTES = 1024 * 1024;
const MAX_LOG_STEPS = 1000;
const publicCa = readFileSync(new URL('./bots/certs/russian-trusted-root-ca.pem', import.meta.url), 'utf8');
export const ROSTELECOM_TRUSTED_CA: readonly string[] = Object.freeze([...rootCertificates, publicCa]);
const apiAgent = new Agent({ ca: [...ROSTELECOM_TRUSTED_CA], rejectUnauthorized: true, keepAlive: true });

export const rostelecomApiTransport: ApiTransport = (url, init, signal) => new Promise((resolve, reject) => {
  const target = new URL(url);
  if (target.origin !== new URL(API_BASE).origin || !API_METHODS.includes(target.pathname.slice(1) as ApiMethod) || target.pathname.indexOf('/', 1) !== -1 || target.search || target.username || target.password) {
    reject(new Error('Недопустимый метод API РТК')); return;
  }
  const req = request(target, { method: 'POST', headers: { ...init.headers, 'Content-Length': String(Buffer.byteLength(init.body)) }, agent: apiAgent, signal }, res => {
    const chunks: Buffer[] = []; let size = 0;
    res.on('data', (part: Buffer) => {
      size += part.length;
      if (size > MAX_BYTES) { req.destroy(new Error('Слишком большой ответ РТК')); return; }
      chunks.push(part);
    });
    res.on('error', reject);
    res.on('end', () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }));
    res.on('close', () => { if (!res.complete) reject(new Error('Ответ РТК оборван')); });
  });
  req.on('error', reject);
  req.end(init.body);
});

export type RecordingDownload = (url: string, signal: AbortSignal) => Promise<Buffer>;
/**
 * Скачивание записи: тот же доверенный корень TLS, только хосты АТС, без
 * переадресаций (иначе проверенный адрес увёл бы на произвольный) и с пределом размера.
 */
export const downloadRostelecomRecording: RecordingDownload = (url, signal) => new Promise((resolve, reject) => {
  const target = trustedRecordingUrl(url);
  if (!target) { reject(new Error('Недопустимая ссылка на запись')); return; }
  const req = request(target, { method: 'GET', agent: apiAgent, signal }, res => {
    if (res.statusCode !== 200) { res.resume(); reject(new Error(t('Запись РТК: HTTP {v0}', { v0: res.statusCode ?? 0 }))); return; }
    if (Number(res.headers['content-length'] ?? 0) > MAX_RECORDING_BYTES) { req.destroy(); reject(new Error('Запись больше допустимого размера')); return; }
    const chunks: Buffer[] = []; let size = 0;
    res.on('data', (part: Buffer) => {
      size += part.length;
      if (size > MAX_RECORDING_BYTES) { req.destroy(new Error('Запись больше допустимого размера')); return; }
      chunks.push(part);
    });
    res.on('error', reject);
    res.on('end', () => resolve(Buffer.concat(chunks)));
    res.on('close', () => { if (!res.complete) reject(new Error('Скачивание записи оборвано')); });
  });
  req.on('error', reject);
  req.end();
});

const object = (v: unknown): Record<string, unknown> | null => v != null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;
const text = (v: unknown): string | null => typeof v === 'string' && v.trim() ? v.trim().slice(0,2048) : typeof v === 'number' && Number.isFinite(v) ? String(v) : null;
const flag = (v: unknown): boolean => v === true || v === 'true' || v === 1;

export function parseProviderLog(value: unknown): { steps: ProviderLogStep[]; truncated: boolean } {
  if (typeof value !== 'string') return { steps: [], truncated: false };
  const parts = value.split(';').filter(Boolean);
  const steps: ProviderLogStep[] = [];
  for (const part of parts.slice(0,MAX_LOG_STEPS)) {
    const match = /^(\d+(?:\.\d+)?):([a-z_\d-]{1,32}):(.*)$/i.exec(part);
    if (!match || !Number.isFinite(Number(match[1]))) continue;
    let decoded = match[3]!;
    try { decoded = decodeURIComponent(decoded); } catch { /* Повреждённый escape остаётся исходным текстом протокола. */ }
    steps.push({ elapsedSeconds: Number(match[1]), code: match[2]!, value: decoded.slice(0,2048) });
  }
  return { steps, truncated: parts.length > MAX_LOG_STEPS };
}

export function normalizeProviderCall(info: Record<string, unknown>): ProviderCallFacts {
  const state = Number(info.state), outbound = Number(info.direction) === 2;
  const duration = info.duration == null || info.duration === '' ? null : Number(info.duration);
  const seconds = info.start_call_date == null || info.start_call_date === '' ? NaN : Number(info.start_call_date);
  const date = Number.isFinite(seconds) && seconds > 0 ? new Date(seconds * 1000) : null;
  const extension = text(info.answering_pin) ?? (outbound ? text(info.orig_pin) : null);
  const sipUri = text(info.answering_sipuri) ?? (outbound ? text(info.orig_number) : null);
  const voicemail = flag(info.is_voicemail);
  const protocol = parseProviderLog(info.session_log);
  return {
    outcome: state === 1 ? 'answered' : state === 2 ? (outbound ? 'not_answered' : 'missed') : 'unknown',
    outcomeSource: 'call_info', answerEvidence: state === 1 ? 'pbx' : 'unknown',
    durationSeconds: duration != null && Number.isFinite(duration) && duration >= 0 ? duration : null,
    startedAt: date && Number.isFinite(date.getTime()) ? date.toISOString() : null,
    requestedNumber: text(info.dest_number), originatingNumber: text(info.orig_number),
    answeredBy: extension || sipUri ? { extension, sipUri, displayName: null, employeeId: null, employeeName: null } : null,
    voicemail, recordingAvailable: flag(info.is_record), ivrSelection: null, ivrSelectionAvailable: false,
    providerLog: protocol.steps, providerLogTruncated: protocol.truncated,
  };
}

export function identifyProviderAnswerer(facts: ProviderCallFacts, directory: ProviderDirectory, domain: string): ProviderCallFacts {
  if (facts.outcome !== 'answered' || facts.voicemail || !facts.answeredBy) return facts;
  const candidate = facts.answeredBy;
  const sip = candidate.sipUri ? /^sips?:([^@;]+)@([^;>]+)$/i.exec(candidate.sipUri.replace(/^<|>$/g,'')) : null;
  const groupPins = new Set(directory.groups.map(group => group.extension));
  const matches = directory.users.filter(user => {
    if (candidate.extension) return user.extension === candidate.extension && !groupPins.has(candidate.extension);
    return sip?.[2]?.toLowerCase() === domain.toLowerCase() && user.login.toLowerCase() === sip[1]?.toLowerCase();
  });
  if (matches.length !== 1) return facts;
  const user = matches[0]!;
  return { ...facts, answerEvidence: 'operator', answeredBy: { ...candidate, extension: user.extension, displayName: user.displayName || user.login } };
}

export function createRostelecomApiClient(config: RostelecomApiConfig, options: ClientOptions = {}) {
  const transport = options.transport ?? rostelecomApiTransport;
  const timeout = options.timeoutMs ?? 12_000;
  if (![config.clientId, config.signingKey, config.domain].every(value => typeof value === 'string' && value.trim())) throw new Error('Реквизиты API РТК не настроены');
  /** succeeded — что считать успехом: у call_back в руководстве РТК успешный пример приходит с result "1". */
  async function post(method: ApiMethod, parameters: Record<string, unknown>,
    succeeded: (data: Record<string, unknown>) => boolean = data => data.result === 0 || data.result === '0'): Promise<Record<string, unknown>> {
    const body = JSON.stringify({ domain: config.domain, ...parameters });
    const signature = createHash('sha256').update(config.clientId).update(body).update(config.signingKey).digest('hex');
    const result = await transport(API_BASE + method, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Client-ID': config.clientId, 'X-Client-Sign': signature }, body }, AbortSignal.timeout(timeout));
    if (result.status !== 200) throw new Error(t('РТК: HTTP {v0}', { v0: result.status }));
    let decoded: unknown;
    try { decoded = JSON.parse(result.text); } catch { throw new Error('РТК вернул некорректный JSON'); }
    const data = object(decoded);
    // resultMessage не копируем в ошибки: провайдер способен повторить реквизиты запроса.
    if (!data || !succeeded(data)) {
      // Только числовой код: по нему видно причину отказа, а текст провайдера может повторять реквизиты.
      const code = data && /^-?\d{1,6}$/.test(String(data.result)) ? ` (код ${String(data.result)})` : '';
      throw new Error(t('API РТК отклонил запрос{v0}', { v0: code }));
    }
    return data;
  }
  async function callInfo(sessionId: string): Promise<ProviderCallFacts> {
    if (!sessionId || sessionId.length > 256) throw new Error('Некорректная сессия звонка');
    const data = await post('call_info', { session_id: sessionId });
    const info = object(data.info);
    if (!info) throw new Error('РТК не передал сведения о звонке');
    return normalizeProviderCall(info);
  }
  async function usersInfo(): Promise<ProviderDirectory> {
    const data = await post('users_info', { user_pin: '' });
    if (!Array.isArray(data.users) || !Array.isArray(data.groups)) throw new Error('РТК не передал справочник сотрудников');
    return {
      users: data.users.map(object).filter((u): u is Record<string, unknown> => u != null).map(u => ({ extension: text(u.pin) ?? '', login: text(u.name) ?? '', displayName: text(u.display_name) ?? '', email: text(u.email) })),
      groups: data.groups.map(object).filter((g): g is Record<string, unknown> => g != null).map(g => ({ extension: text(g.pin) ?? '', name: text(g.name) ?? '' })),
    };
  }
  /** Временная одноразовая ссылка: годится только для немедленного скачивания с этого же сервера. */
  async function getRecord(sessionId: string): Promise<string> {
    if (!sessionId || sessionId.length > 256) throw new Error('Некорректная сессия звонка');
    const data = await post('get_record', { session_id: sessionId }, answer => trustedRecordingUrl(text(answer.url) ?? '') != null);
    return trustedRecordingUrl(text(data.url) ?? '')!.toString();
  }
  /** АТС звонит на добавочный сотрудника и после ответа соединяет его с клиентом. */
  async function callBack(input: { phone: string; extension: string }): Promise<{ sessionId: string | null }> {
    if (!/^\d{7,15}$/.test(input.phone)) throw new Error('Номер клиента не распознан');
    if (!/^\d{1,10}$/.test(input.extension)) throw new Error('Некорректный добавочный сотрудника');
    const data = await post('call_back', { request_number: `+${input.phone}`, from_pin: input.extension },
      // В руководстве РТК успешный пример приходит с result "1" и сессией; без сессии успех — только result 0.
      answer => { const session = text(answer.session_id); return session != null ? session.length <= 256 : answer.result === 0 || answer.result === '0'; });
    return { sessionId: text(data.session_id) };
  }
  return { callInfo, usersInfo, getRecord, callBack };
}
