import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type { RequestHandler, Response } from 'express';

function headerText(value: unknown): string {
  return Array.isArray(value) ? value.join(', ') : value == null ? '' : String(value);
}

/**
 * Время от входа в Express до отправки заголовков: авторизация, очередь пула,
 * SQL, внешние вызовы и сериализация. Это не отдельное время БД и не передача
 * тела клиенту. Для streaming-ответов измеряется только подготовка потока.
 */
export function requestTiming(now: () => number = () => performance.now()): RequestHandler {
  return (req, res, next) => {
    const started = now();
    const original = res.writeHead;
    res.writeHead = function (this: Response, ...args: unknown[]) {
      if (!this.headersSent) {
        // writeHead может принять свои заголовки, которые сильнее setHeader.
        // Выносим только диагностические; остальные передаём без изменений.
        const headerIndex = typeof args[1] === 'string' ? 2 : 1;
        const supplied = args[headerIndex];
        let explicitTiming = '';
        if (Array.isArray(supplied)) {
          const kept: unknown[] = [];
          for (let i = 0; i < supplied.length; i += 2) {
            const key = String(supplied[i]).toLowerCase();
            if (key === 'server-timing') explicitTiming = [explicitTiming, headerText(supplied[i + 1])].filter(Boolean).join(', ');
            else if (key !== 'x-request-id') kept.push(supplied[i], supplied[i + 1]);
          }
          args[headerIndex] = kept;
        } else if (supplied && typeof supplied === 'object') {
          const kept: Record<string, unknown> = {};
          for (const [name, value] of Object.entries(supplied)) {
            const key = name.toLowerCase();
            if (key === 'server-timing') explicitTiming = headerText(value);
            else if (key !== 'x-request-id') kept[name] = value;
          }
          args[headerIndex] = kept;
        }
        const elapsed = Math.max(0, now() - started);
        const prior = explicitTiming || headerText(this.getHeader('Server-Timing'));
        this.setHeader('Server-Timing', [prior, `app;dur=${elapsed.toFixed(1)}`].filter(Boolean).join(', '));
        // req.id задаёт pino-http. Заголовку клиента X-Request-ID не доверяем.
        const id = String(req.id ?? '');
        this.setHeader('X-Request-ID', /^[a-zA-Z0-9._:-]{1,100}$/.test(id) ? id : randomUUID());
      }
      return Reflect.apply(original, this, args);
    } as typeof res.writeHead;
    next();
  };
}
