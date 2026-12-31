import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { phoneKey, stripPhoneExtension } from '@avateam/shared';
import { pool, runWithAccount } from '../db.js';
import { accountId } from '../metamodel.js';
import { inPrimaryAccount } from '../primary-account.js';
import { log } from '../logger.js';
import { refreshRostelecomSession } from './rostelecom-enrichment.js';
import { scheduleCallRecording } from './call-recordings.js';

const lg = log('rostelecom');
import { recordRostelecomEvent } from './rostelecom-store.js';
import { normalizeRostelecomTimestamp, type RostelecomCallEvent } from './rostelecom-state.js';

export interface RostelecomConfig {
  clientId: string;
  signingKey: string;
  domain: string;
  accountId?: number;
}

export function rostelecomTenantsConfig(env: NodeJS.ProcessEnv = process.env): readonly RostelecomConfig[] {
  const raw = env.ROSTELECOM_TENANTS_JSON?.trim();
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: RostelecomConfig[] = [];
    for (const item of parsed) {
      if (typeof item !== 'object' || item === null) continue;
      const rec = item as Record<string, unknown>;
      const clientId = typeof rec.clientId === 'string' ? rec.clientId.trim() : '';
      const signingKey = typeof rec.signingKey === 'string' ? rec.signingKey.trim() : '';
      const domain = typeof rec.domain === 'string' ? rec.domain.trim().toLowerCase() : '';
      const accId = Number(rec.accountId);
      if (clientId && signingKey && domain && Number.isSafeInteger(accId) && accId > 0) {
        out.push({ clientId, signingKey, domain, accountId: accId });
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function rostelecomConfig(clientIdHint?: string, env: NodeJS.ProcessEnv = process.env): RostelecomConfig | null {
  const tenants = rostelecomTenantsConfig(env);
  if (tenants.length > 0) {
    if (clientIdHint) {
      const matched = tenants.find((t) => t.clientId === clientIdHint);
      if (matched) return matched;
    }
    return tenants[0] ?? null;
  }
  const clientId = env.ROSTELECOM_CLIENT_ID?.trim();
  const signingKey = env.ROSTELECOM_SIGNING_KEY?.trim();
  const domain = env.ROSTELECOM_DOMAIN?.trim().toLowerCase();
  return clientId && signingKey && domain ? { clientId, signingKey, domain } : null;
}

type SignedRequest = Request & { rostelecomRawBody?: Buffer };

/** Must be registered before the general JSON parser: whitespace is signed too. */
export function captureRostelecomBody(req: IncomingMessage, _res: unknown, body: Buffer): void {
  (req as IncomingMessage & { rostelecomRawBody?: Buffer }).rostelecomRawBody = body;
}

/** Ростелеком API guide 2/2019, p.10: SHA256(clientId + original JSON + key). */
export function rostelecomSignature(config: RostelecomConfig, rawBody: Buffer): string {
  return createHash('sha256').update(config.clientId).update(rawBody).update(config.signingKey).digest('hex');
}

export function verifyRostelecomDelivery(
  config: RostelecomConfig | null, clientId: string | undefined,
  signature: string | undefined, rawBody: Buffer | undefined,
): { ok: true } | { ok: false; status: 401 | 503 } {
  // No development bypass: this public route can expose contact names.
  if (!config?.clientId || !config.signingKey || !config.domain) return { ok: false, status: 503 };
  if (clientId !== config.clientId || !rawBody || !signature || !/^[a-f\d]{64}$/i.test(signature)) {
    return { ok: false, status: 401 };
  }
  const expected = Buffer.from(rostelecomSignature(config, rawBody), 'hex');
  return timingSafeEqual(expected, Buffer.from(signature, 'hex')) ? { ok: true } : { ok: false, status: 401 };
}

const address = z.string().min(1).max(512);
const numberInfoSchema = z.object({ domain: z.string().min(1).max(253), from_number: address, request_number: address });
const timestampSchema = z.string().max(40).refine((value) => normalizeRostelecomTimestamp(value) !== null);
const callEventSchema = z.object({
  session_id: z.string().min(1).max(256), timestamp: timestampSchema,
  type: z.enum(['incoming', 'outbound', 'internal']),
  state: z.enum(['new', 'calling', 'connected', 'disconnected', 'end']),
  from_number: address, request_number: address,
  from_pin: z.string().max(100).optional(), request_pin: z.string().max(100).optional(),
  disconnect_reason: z.string().max(500).optional(),
  is_record: z.enum(['true', 'false', '']).optional(),
});

/** Never combine digits from the SIP hostname with the actual caller number. */
function phoneFromAddress(value: string): string | null {
  const trimmed = value.trim().replace(/^<|>$/g, '');
  const sipUser = /^sips?:([^@]+)@/i.exec(trimmed)?.[1];
  const user = (sipUser ?? trimmed).split(';')[0] ?? '';
  const main = stripPhoneExtension(user);
  if (!/^\+?[\d\s().-]+$/.test(main)) return null;
  const key = phoneKey(main);
  return key && key.length <= 15 ? key : null;
}

/** Read-only caller lookup; matches the confirmed-number rules of normal inbound. */
async function lookupContact(phone: string): Promise<string | null> {
  const acc = await accountId();
  const row = (await pool.query<{ title: string }>(
    `SELECT r.title FROM records r JOIN object_types ot ON ot.id=r.object_type_id
     WHERE r.account_id=$1 AND ot.key='contact' AND r.deleted_at IS NULL
       AND $2 = ANY(phone_keys(r.data->>'phone') || phone_keys(r.data->>'phones'))
       AND phone_key(r.data->>'_phoneFromSignature') IS DISTINCT FROM $2
     ORDER BY r.id LIMIT 1`,
    [acc, phone],
  )).rows[0];
  return row?.title ?? null;
}

export interface RostelecomDependencies {
  config(clientIdHint?: string): RostelecomConfig | null;
  inAccount<T>(fn: () => Promise<T>, accountIdOverride?: number): Promise<T>;
  lookupContact(phone: string): Promise<string | null>;
  recordEvent(event: RostelecomCallEvent): Promise<void>;
  refreshSession?(domain: string, sessionId: string): Promise<void>;
  /** Забрать запись разговора в своё хранилище; признак записи мог прийти только из call_info. */
  scheduleRecording?(domain: string, sessionId: string): Promise<unknown>;
}

const defaults: RostelecomDependencies = {
  config: (clientIdHint) => rostelecomConfig(clientIdHint),
  inAccount: (fn, accountIdOverride) =>
    accountIdOverride && Number.isSafeInteger(accountIdOverride) && accountIdOverride > 0
      ? runWithAccount(accountIdOverride, fn)
      : inPrimaryAccount(fn),
  lookupContact,
  recordEvent: recordRostelecomEvent,
  refreshSession: refreshRostelecomSession,
  scheduleRecording: (domain, sessionId) => scheduleCallRecording(domain, sessionId),
};

export function createRostelecomHandlers(deps: RostelecomDependencies = defaults) {
  function authenticate(req: SignedRequest, res: Response): RostelecomConfig | null {
    const clientId = req.get('X-Client-ID');
    const config = deps.config(clientId);
    const result = verifyRostelecomDelivery(config, clientId, req.get('X-Client-Sign'), req.rostelecomRawBody);
    if (result.ok) return config;
    res.status(result.status).json({ result: result.status, resultMessage:
      result.status === 503 ? 'Интеграция Ростелеком не настроена' : 'Неверная подпись Ростелеком' });
    return null;
  }

  return {
    async getNumberInfo(req: Request, res: Response): Promise<void> {
      const config = authenticate(req, res);
      if (!config) return;
      const parsed = numberInfoSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ result: 400, resultMessage: 'Неверный формат запроса Ростелеком' });
        return;
      }
      if (parsed.data.domain.toLowerCase() !== config.domain.toLowerCase()) {
        res.status(403).json({ result: 403, resultMessage: 'Домен АТС не совпадает' });
        return;
      }
      const phone = phoneFromAddress(parsed.data.from_number);
      const name = phone ? await deps.inAccount(() => deps.lookupContact(phone), config.accountId) : null;
      res.json({ result: 0, resultMessage: '', displayName: name ?? '' });
    },

    async callEvents(req: Request, res: Response): Promise<void> {
      const config = authenticate(req, res);
      if (!config) return;
      const parsed = callEventSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ result: 400, resultMessage: 'Неверный формат события Ростелеком' });
        return;
      }
      const event = parsed.data;
      // Каждое плечо нужно для результата и переадресаций; бизнес-звонок создаётся журналом один раз.
      await deps.inAccount(() => deps.recordEvent({
        domain: config.domain, sessionId: event.session_id, type: event.type, state: event.state,
        originalTimestamp: event.timestamp, occurredAt: normalizeRostelecomTimestamp(event.timestamp)!,
        receivedAt: new Date().toISOString(), fromNumber: event.from_number, requestNumber: event.request_number,
        ...(event.from_pin ? { fromPin: event.from_pin } : {}),
        ...(event.request_pin ? { requestPin: event.request_pin } : {}),
        ...(event.disconnect_reason ? { disconnectReason: event.disconnect_reason } : {}),
        recordingAvailable: event.is_record === 'true',
      }), config.accountId);
      // A failed transaction throws before this response so the provider can retry.
      res.json({ result: 0, resultMessage: '' });
      // Provider reads must never delay the ACK or undo a committed delivery.
      if (event.state === 'end') {
        void (async () => {
          if (deps.refreshSession) {
            await deps.inAccount(() => deps.refreshSession!(config.domain, event.session_id), config.accountId)
              .catch(() => { lg.warn('Не удалось уточнить завершённый звонок РТК'); });
          }
          // Запись ставится в очередь после уточнения: is_record надёжнее виден в call_info.
          if (deps.scheduleRecording) {
            await deps.inAccount(() => deps.scheduleRecording!(config.domain, event.session_id), config.accountId)
              .catch(() => { lg.warn('Не удалось поставить запись разговора в очередь'); });
          }
        })();
      }
    },
  };
}

export function createRostelecomRouter(deps: RostelecomDependencies = defaults): Router {
  const router = Router();
  const handlers = createRostelecomHandlers(deps);
  router.post('/get_number_info', (req, res, next) => { handlers.getNumberInfo(req, res).catch(next); });
  router.post('/call_events', (req, res, next) => { handlers.callEvents(req, res).catch(next); });
  return router;
}

export const rostelecomRouter = createRostelecomRouter();
