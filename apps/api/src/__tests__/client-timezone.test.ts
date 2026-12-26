import { describe, expect, it } from 'vitest';
import type { Request, Response } from 'express';
import { clientTimeZone, clientTimeZoneMiddleware, CLIENT_TIMEZONE_HEADER } from '../client-timezone.js';

/**
 * Пояс браузера приходит заголовком X-Time-Zone (жучки №204, №206, №210):
 * без него сервер при организации на умолчании UTC считал «сегодня» по UTC.
 * Заголовок — ввод клиента: неизвестный или чрезмерно длинный пояс отбрасываем.
 */
function seen(header: string | undefined): string | null {
  const req = { get: (name: string) => (name.toLowerCase() === CLIENT_TIMEZONE_HEADER ? header : undefined) } as unknown as Request;
  let got: string | null = 'не вызван';
  clientTimeZoneMiddleware(req, {} as Response, () => { got = clientTimeZone(); });
  return got;
}

describe('пояс браузера из заголовка', () => {
  it('известный пояс виден коду запроса', () => {
    expect(seen('Asia/Yakutsk')).toBe('Asia/Yakutsk');
  });

  it('нет заголовка — пояса нет', () => {
    expect(seen(undefined)).toBeNull();
  });

  it('неизвестный, пустой или слишком длинный пояс отбрасывается', () => {
    expect(seen('Mars/Olympus')).toBeNull();
    expect(seen('   ')).toBeNull();
    expect(seen(`Asia/${'x'.repeat(100)}`)).toBeNull();
  });

  it('имя в другом регистре приводится к каноническому, смещение не принимается', () => {
    expect(seen('asia/yakutsk')).toBe('Asia/Yakutsk');
    expect(seen('+05:30')).toBeNull();
  });

  it('вне запроса пояса нет', () => {
    expect(clientTimeZone()).toBeNull();
  });
});
