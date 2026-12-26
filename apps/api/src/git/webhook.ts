// Приём вебхука GitLab: подлинность → журнал → ответ → обработка (GitLab #162).
//
// Ответ 200 уходит сразу после записи в журнал: GitLab ждёт ответа считанные
// секунды и после четырёх неудач подряд выключает вебхук сам. Обработка идёт
// следом в том же процессе, а упавшее повторяет worker из журнала.
//
// Маршрут публичный (до requireAuth): аккаунт — основной (primary-account.ts),
// вся работа — внутри него.
import type { IncomingMessage } from 'node:http';
import type { Request, Response } from 'express';
import { inPrimaryAccount } from '../primary-account.js';
import { runWithAccount } from '../db.js';
import { log } from '../logger.js';
import { deliveryIdOf, verifyGitlabDelivery, type HeaderBag } from './signature.js';
import { candidateRepo, repoOfVerifiedEvent, webhookSecrets, type GitlabProjectInfo } from './repos.js';
import { processEvent, recordDelivery, type GitEventHandler } from './events.js';

const lg = log('git');

/** Сырое тело нужно для HMAC: подпись считается по байтам, а не по разобранному JSON. */
export function captureRawBody(req: IncomingMessage, _res: unknown, buf: Buffer): void {
  (req as IncomingMessage & { rawBody?: Buffer }).rawBody = buf;
}

const MESSAGES = {
  not_configured: 'Вебхук GitLab не настроен: задайте signing token или секрет',
  signature_required: 'Нужна подпись GitLab (webhook-signature): в настройках вебхука задан signing token',
  bad_signature: 'Неверная подпись GitLab',
  stale: 'Подпись GitLab устарела',
  bad_token: 'Неверный токен GitLab',
} as const;

function projectOf(payload: Record<string, unknown>): GitlabProjectInfo | undefined {
  const p = payload.project;
  return p && typeof p === 'object' ? (p as GitlabProjectInfo) : undefined;
}

export function gitlabWebhookHandler(handler: GitEventHandler) {
  return async (req: Request, res: Response): Promise<void> => {
    const payload = (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) ? req.body as Record<string, unknown> : null;
    const raw = (req as Request & { rawBody?: Buffer }).rawBody;
    const headers = req.headers as HeaderBag;

    const outcome = await inPrimaryAccount(async (acc) => {
      const candidate = payload ? await candidateRepo(projectOf(payload)) : null;
      const secrets = await webhookSecrets(candidate);
      const verdict = verifyGitlabDelivery({
        headers, rawBody: raw ?? JSON.stringify(req.body ?? null), signingSecrets: secrets.signing, tokens: secrets.tokens,
      });
      if (!verdict.ok) return { status: verdict.status, body: { error: MESSAGES[verdict.reason] } } as const;
      if (!payload) return { status: 400, body: { error: 'Тело вебхука — JSON-объект' } } as const;

      const repo = await repoOfVerifiedEvent(projectOf(payload));
      const deliveryId = deliveryIdOf(headers, raw ?? JSON.stringify(payload));
      const eventName = String(headers['x-gitlab-event'] ?? '');
      const saved = await recordDelivery({ deliveryId, eventName, payload, repoId: repo?.id ?? null });
      return { status: 200, body: { ok: true, duplicate: saved.duplicate, eventId: saved.id }, eventId: saved.id, acc } as const;
    });

    res.status(outcome.status).json(outcome.body);
    if (outcome.status !== 200 || !('eventId' in outcome) || outcome.eventId == null) return;
    const { eventId, acc } = outcome;
    setImmediate(() => {
      runWithAccount(acc, () => processEvent(eventId, handler))
        .catch((err) => lg.error({ err, eventId }, 'обработка события Git сорвалась'));
    });
  };
}
