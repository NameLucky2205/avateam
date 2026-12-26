import { describe, expect, it, vi } from 'vitest';

vi.mock('../auth', () => ({ authHeader: () => ({}), clearAuth: vi.fn() }));

import { HttpError } from '../http';
import { humanizeError } from './human-error';

describe('humanizeError (#211)', () => {
  it('переводит сетевые ошибки браузера и сохраняет сырой текст в detail', () => {
    for (const raw of [
      'Failed to fetch',
      'TypeError: Failed to fetch',
      'NetworkError when attempting to fetch resource.',
      'Load failed',
    ]) {
      expect(humanizeError(new TypeError(raw))).toEqual({
        message: 'Нет связи с сервером. Проверьте подключение к интернету.',
        detail: raw,
      });
    }
  });

  it('переводит HTTP 500 и Internal Server Error', () => {
    expect(humanizeError(new HttpError('HTTP 500', { status: 500 }))).toEqual({
      message: 'Ошибка на сервере. Попробуйте повторить через минуту.',
      detail: 'HTTP 500',
    });
    expect(humanizeError(new Error('Internal Server Error'))).toEqual({
      message: 'Ошибка на сервере. Попробуйте повторить через минуту.',
      detail: 'Internal Server Error',
    });
    expect(humanizeError(new HttpError('Внутренняя ошибка', { status: 500 }))).toEqual({
      message: 'Ошибка на сервере. Попробуйте повторить через минуту.',
      detail: 'Внутренняя ошибка',
    });
  });

  it('переводит HTTP 502, 503 и 504 в временную недоступность сервера', () => {
    for (const status of [502, 503, 504] as const) {
      expect(humanizeError(new HttpError(`HTTP ${status}`, { status }))).toEqual({
        message: 'Сервер временно недоступен. Попробуйте ещё раз.',
        detail: `HTTP ${status}`,
      });
    }
    expect(humanizeError(new Error('502 Bad Gateway'))).toEqual({
      message: 'Сервер временно недоступен. Попробуйте ещё раз.',
      detail: '502 Bad Gateway',
    });
  });

  it('переводит HTTP 401 в истечение сессии', () => {
    expect(humanizeError(new HttpError('Требуется вход', { status: 401 }))).toEqual({
      message: 'Сессия истекла — войдите заново.',
      detail: 'Требуется вход',
    });
    expect(humanizeError(new Error('HTTP 401'))).toEqual({
      message: 'Сессия истекла — войдите заново.',
      detail: 'HTTP 401',
    });
  });

  it('для HTTP 403 сохраняет русское сообщение сервера или подставляет понятный текст', () => {
    expect(humanizeError(new HttpError('Нет доступа к этому проекту', { status: 403 }))).toEqual({
      message: 'Нет доступа к этому проекту',
    });
    expect(humanizeError(new HttpError('Forbidden', { status: 403 }))).toEqual({
      message: 'Недостаточно прав для этого действия.',
      detail: 'Forbidden',
    });
    expect(humanizeError(new Error('HTTP 403'))).toEqual({
      message: 'Недостаточно прав для этого действия.',
      detail: 'HTTP 403',
    });
  });

  it('сохраняет уже русские сообщения валидации и HttpError с details', () => {
    expect(humanizeError(new Error('Укажите название договора'))).toEqual({
      message: 'Укажите название договора',
    });

    const zodErr = new HttpError('ИНН должен содержать 10 или 12 цифр', {
      status: 400,
      details: [{ path: ['data', 'inn'], message: 'ИНН должен содержать 10 или 12 цифр' }],
    });
    expect(humanizeError(zodErr)).toEqual({
      message: 'ИНН должен содержать 10 или 12 цифр',
    });

    const english400WithRussianField = new HttpError('Validation failed', {
      status: 400,
      details: [{ path: ['title'], message: 'Название обязательно' }],
    });
    expect(humanizeError(english400WithRussianField)).toEqual({
      message: 'Название обязательно',
      detail: 'Validation failed',
    });
  });

  it('аккуратно обрабатывает неизвестные и нетехнические значения', () => {
    expect(humanizeError(new Error('Unexpected token < in JSON'))).toEqual({
      message: 'Не удалось выполнить запрос. Попробуйте ещё раз.',
      detail: 'Unexpected token < in JSON',
    });
    expect(humanizeError(null)).toEqual({
      message: 'Не удалось выполнить запрос. Попробуйте ещё раз.',
    });
  });
});
