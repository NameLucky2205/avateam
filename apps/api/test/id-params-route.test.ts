import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import { registerIdParams } from '../src/http/id-params.js';

/**
 * Собирательные пути под /api/records не должны падать в 404.
 *
 * Найдено 15.09.2026 на боевом: список задач встречал человека красной плашкой
 * «Маршрут не найден: POST /api/records/search». Маршрут был на месте — до него
 * не доходило. Проверка параметра :id срабатывает раньше маршрута (её тянет
 * app.use('/api/records/:id', …), закрывающий мутации от наблюдателя), видит
 * слово «search» вместо номера и отвечает 404, обрывая поиск обработчика.
 *
 * Здесь воспроизведена та же связка: параметр, префиксный middleware и
 * маршруты-слова рядом с маршрутом-номером.
 */

const app = express();
app.use(express.json());
registerIdParams(app);

// Тот самый префиксный middleware, из-за которого проверка параметра
// срабатывает на каждом пути под /api/records.
app.use('/api/records/:id', (_req, _res, next) => { next(); });

app.post('/api/records/search', (_req, res) => { res.json({ found: 'ok' }); });
app.post('/api/records/counts', (_req, res) => { res.json({ counts: 'ok' }); });
app.get('/api/records/:id', (req, res) => { res.json({ id: Number(req.params.id) }); });
app.post('/api/records/:id/status', (req, res) => { res.json({ status: 'set', id: Number(req.params.id) }); });

// Дочерний роутер с собственной регистрацией id-params: в Express 4 app.param
// не срабатывает на маршрутах дочернего Router без явного registerIdParams(router).
const subRouter = express.Router();
registerIdParams(subRouter);
subRouter.get('/boards/my-cards', (_req, res) => { res.json({ mine: true }); });
subRouter.get('/boards/:id/cards', (req, res) => { res.json({ boardId: Number(req.params.id) }); });
app.use('/api', subRouter);

app.use('/api', (req, res) => {
  res.status(404).json({ error: `Маршрут не найден: ${req.method} ${req.baseUrl}${req.path}` });
});

let server: Server;
let base = '';

beforeAll(async () => {
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      const addr = server.address();
      base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
      resolve();
    });
  });
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function call(method: string, path: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(method === 'GET' ? {} : { body: '{}' }),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

describe('слово на месте номера', () => {
  it('поиск по фильтру доходит до своего обработчика', async () => {
    const { status, body } = await call('POST', '/api/records/search');

    expect(status).toBe(200);
    expect(body.found).toBe('ok');
  });

  it('счётчики папок — тоже', async () => {
    const { status } = await call('POST', '/api/records/counts');

    expect(status).toBe(200);
  });

  /*
   * Пропуская маршрут, нельзя потерять сам отказ: путь, которого нет, обязан
   * остаться 404 — иначе опечатка в адресе молча вернёт пустой успех.
   */
  it('несуществующий путь остаётся 404', async () => {
    const { status, body } = await call('POST', '/api/records/nonesuch');

    expect(status).toBe(404);
    expect(String(body.error)).toContain('Маршрут не найден');
  });
});

describe('номер на месте номера', () => {
  it('карточка записи открывается', async () => {
    const { status, body } = await call('GET', '/api/records/60225');

    expect(status).toBe(200);
    expect(body.id).toBe(60225);
  });

  it('вложенный маршрут с номером работает', async () => {
    const { status, body } = await call('POST', '/api/records/60225/status');

    expect(status).toBe(200);
    expect(body.id).toBe(60225);
  });
});

describe('мусор на месте номера', () => {
  /*
   * «58488.5» и «-1» — не другой маршрут и не запись: это ошибка в запросе, и
   * сказать о ней надо прямо, а не прятать за 404.
   */
  it('дробное число — понятный отказ 400', async () => {
    const { status, body } = await call('GET', '/api/records/58488.5');

    expect(status).toBe(400);
    expect(String(body.error)).toContain('Некорректный id');
  });

  it('ноль и отрицательное — тоже 400', async () => {
    expect((await call('GET', '/api/records/0')).status).toBe(400);
    expect((await call('GET', '/api/records/-5')).status).toBe(400);
  });
});

describe('дочерний express.Router с registerIdParams', () => {
  it('статический путь-слово доходит до обработчика', async () => {
    const { status, body } = await call('GET', '/api/boards/my-cards');
    expect(status).toBe(200);
    expect(body.mine).toBe(true);
  });

  it('валидный номер проходит, дробное число — 400', async () => {
    const ok = await call('GET', '/api/boards/42/cards');
    expect(ok.status).toBe(200);
    expect(ok.body.boardId).toBe(42);
    const bad = await call('GET', '/api/boards/58488.5/cards');
    expect(bad.status).toBe(400);
    expect(String(bad.body.error)).toContain('Некорректный id');
  });
});
