import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { AiUnavailableError, getAiProvider } from '../src/ai/provider.js';

/**
 * Из чего складывается запрос к ИИ-шлюзу и что происходит, когда он молчит.
 *
 * Сеть не трогаем — подменяем fetch. Боевой шлюз доступен только из служебной
 * сети, и тест, ходящий туда по-настоящему, красный на любой машине разработчика.
 *
 * Поводом стали две пятисотки в панели AI Ask 14.09.2026: модель main перед
 * ответом писала полстраницы английских рассуждений, тратила на них 6–16 секунд
 * и не укладывалась в отведённые 20. Замер с боевого: тот же вопрос с
 * выключенными рассуждениями отвечается за 0,3 секунды.
 */

const ENV_KEYS = ['AI_PROVIDER', 'AI_API_KEY', 'AI_BASE_URL', 'AI_MODEL', 'AI_TIMEOUT_MS', 'AI_DISABLE_THINKING'] as const;
const saved: Record<string, string | undefined> = {};

/** Подменить fetch ответом шлюза и вернуть доступ к отправленному телу. */
function captureRequest(): { body: () => Record<string, unknown> } {
  let sent: Record<string, unknown> = {};
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    sent = JSON.parse(String(init.body)) as Record<string, unknown>;
    return new Response(
      JSON.stringify({ choices: [{ message: { content: 'Готово.' } }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }));
  return { body: () => sent };
}

beforeEach(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  process.env.AI_API_KEY = 'test-key';
  process.env.AI_BASE_URL = 'http://gateway.test/llm/v1';
  process.env.AI_MODEL = 'main';
  delete process.env.AI_TIMEOUT_MS;
  delete process.env.AI_DISABLE_THINKING;
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
  }
  vi.unstubAllGlobals();
});

describe('запрос к ИИ-шлюзу', () => {
  /*
   * Рассуждения модели — не украшение ответа, а его стоимость: они занимают
   * секунды и кончаются таймаутом. Выключаем их на входе, а не вычищаем из
   * результата: вычистить можно только то, что уже дождались.
   */
  it('локальному шлюзу говорит не рассуждать вслух', async () => {
    process.env.AI_PROVIDER = 'openai-compatible';
    const captured = captureRequest();

    await getAiProvider().chat({ messages: [{ role: 'user', content: 'привет' }] });

    expect(captured.body().chat_template_kwargs).toEqual({ enable_thinking: false });
  });

  /*
   * У OpenAI такого параметра нет, и лишнее поле в теле — это 400, то есть
   * ровно та ошибка, от которой мы уходим. Настройка едет только туда, где
   * её понимают.
   */
  it('настоящему OpenAI лишнего параметра не отправляет', async () => {
    process.env.AI_PROVIDER = 'openai';
    const captured = captureRequest();

    await getAiProvider().chat({ messages: [{ role: 'user', content: 'привет' }] });

    expect(captured.body().chat_template_kwargs).toBeUndefined();
  });

  it('рассуждения можно вернуть настройкой окружения', async () => {
    process.env.AI_PROVIDER = 'openai-compatible';
    process.env.AI_DISABLE_THINKING = 'false';
    const captured = captureRequest();

    await getAiProvider().chat({ messages: [{ role: 'user', content: 'привет' }] });

    expect(captured.body().chat_template_kwargs).toBeUndefined();
  });
});

describe('шлюз не ответил', () => {
  /*
   * Наружу уходит текст для человека, внутрь — подробности для журнала.
   * Прежде это была голая Error, которую обработчик запросов превращал в
   * «Внутренняя ошибка»: человек видел красную плашку без единой подсказки,
   * что делать дальше.
   */
  it('таймаут становится понятным отказом, а не пятисоткой', async () => {
    process.env.AI_PROVIDER = 'openai-compatible';
    process.env.AI_TIMEOUT_MS = '30';
    vi.stubGlobal('fetch', vi.fn((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => {
        reject(Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' }));
      });
    })));

    const call = getAiProvider().chat({ messages: [{ role: 'user', content: 'привет' }] });

    await expect(call).rejects.toBeInstanceOf(AiUnavailableError);
    await call.catch((err: AiUnavailableError) => {
      expect(err.message).toMatch(/не ответил/i);
      expect(err.detail).toContain('30');
    });
  });

  it('недоступную сеть тоже объясняет по-человечески', async () => {
    process.env.AI_PROVIDER = 'openai-compatible';
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('fetch failed'); }));

    const call = getAiProvider().chat({ messages: [{ role: 'user', content: 'привет' }] });

    await expect(call).rejects.toBeInstanceOf(AiUnavailableError);
    await call.catch((err: AiUnavailableError) => {
      expect(err.detail).toContain('fetch failed');
    });
  });

  /*
   * Обрыв соединения на шлюзе — событие одиночное: из семи запросов подряд с
   * боевого 14.09.2026 сорвался ровно один, остальные прошли за 1–5 секунд.
   * Гнать человека повторять вопрос ради такой осечки незачем — повторяем сами,
   * один раз.
   */
  it('одиночный обрыв соединения переживает сам, без участия человека', async () => {
    process.env.AI_PROVIDER = 'openai-compatible';
    let attempt = 0;
    vi.stubGlobal('fetch', vi.fn(async () => {
      attempt += 1;
      if (attempt === 1) throw new Error('fetch failed');
      return new Response(
        JSON.stringify({ choices: [{ message: { content: 'Ответ со второй попытки.' } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }));

    const result = await getAiProvider().chat({ messages: [{ role: 'user', content: 'привет' }] });

    expect(result.text).toBe('Ответ со второй попытки.');
    expect(attempt).toBe(2);
  });

  /*
   * Таймаут — не осечка связи, а занятая модель: повтор удвоил бы ожидание и
   * добавил шлюзу работы ровно тогда, когда ему и так тяжело.
   */
  it('таймаут не повторяет — ждать вдвое дольше некуда', async () => {
    process.env.AI_PROVIDER = 'openai-compatible';
    process.env.AI_TIMEOUT_MS = '30';
    const fetchMock = vi.fn((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => {
        reject(Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' }));
      });
    }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(getAiProvider().chat({ messages: [{ role: 'user', content: 'привет' }] }))
      .rejects.toBeInstanceOf(AiUnavailableError);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  /*
   * Черновики писем и ответы агентов офлайн-безопасны по договорённости:
   * complete() отдаёт «(ИИ недоступен)» вместо исключения. Новый класс ошибки
   * не должен эту договорённость сломать.
   */
  it('черновики остаются офлайн-безопасными', async () => {
    process.env.AI_PROVIDER = 'openai-compatible';
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('fetch failed'); }));

    const text = await getAiProvider().complete({ prompt: 'Ответь клиенту' });

    expect(text).toBe('(ИИ недоступен)');
  });
});
