// Проверка входа: расход токенов и ссылки на код приходят снаружи.
//
// Живая база здесь не нужна — проверяем ровно то, что решает, попадёт ли мусор
// в карточку: границы чисел и разбор адреса коммита.
import { describe, test, expect } from 'vitest';
import { validateTokens, MAX_CACHED_PER_ENTRY, MAX_TOKENS_PER_ENTRY } from '../agent-usage.js';
import { validateCommitUrl, commitSha } from '../record-commits.js';

const status = (fn: () => unknown): number | undefined => {
  try { fn(); return undefined; } catch (e) { return (e as { status?: number }).status; }
};

describe('validateTokens', () => {
  test('целое в пределах потолка проходит', () => {
    expect(validateTokens(0, 'tokensIn')).toBe(0);
    expect(validateTokens(12_345, 'tokensIn')).toBe(12_345);
    expect(validateTokens(MAX_TOKENS_PER_ENTRY, 'tokensIn')).toBe(MAX_TOKENS_PER_ENTRY);
  });

  test('пропуск значения считается нулём, а не ошибкой', () => {
    expect(validateTokens(undefined, 'tokensOut')).toBe(0);
    expect(validateTokens(null, 'tokensOut')).toBe(0);
  });

  test('отрицательное, дробное, строка и лишний ноль отвергаются', () => {
    for (const bad of [-1, 1.5, '100', NaN, MAX_TOKENS_PER_ENTRY + 1]) {
      expect(status(() => validateTokens(bad, 'tokensIn'))).toBe(400);
    }
  });

  test('у кэша потолок свой: сотни миллионов — это измеренный расход, а не опечатка', () => {
    expect(status(() => validateTokens(200_000_000, 'tokensCached'))).toBe(400);
    expect(validateTokens(200_000_000, 'tokensCached', MAX_CACHED_PER_ENTRY)).toBe(200_000_000);
    expect(status(() => validateTokens(MAX_CACHED_PER_ENTRY + 1, 'tokensCached', MAX_CACHED_PER_ENTRY))).toBe(400);
  });
});

describe('validateCommitUrl', () => {
  test('обычный адрес GitLab проходит', () => {
    const url = 'https://git.example.test/group/project/-/commit/70beb66f4c';
    expect(validateCommitUrl(url)).toBe(url);
  });

  test('javascript: и прочие схемы в карточку не попадают', () => {
    for (const bad of ['javascript:alert(1)', 'data:text/html,<script>', 'ftp://x/y']) {
      expect(status(() => validateCommitUrl(bad))).toBe(400);
    }
  });

  test('пустое и не-строка отвергаются', () => {
    for (const bad of ['', '   ', null, 42]) {
      expect(status(() => validateCommitUrl(bad))).toBe(400);
    }
  });
});

describe('commitSha', () => {
  // Хеш хранится полным (GitLab #167): обрезка до 10 знаков давала второй
  // «коммит» рядом с ручной ссылкой в 7 знаков. Ссылка строится из настройки
  // репозитория — см. git/urls.test.ts и __tests__/git-links.test.ts.
  test('хеш берётся из хвоста адреса — полностью', () => {
    expect(commitSha('https://gl/x/-/commit/70beb66f4c1709c064b5baf2796e36f1ff047953', undefined))
      .toBe('70beb66f4c1709c064b5baf2796e36f1ff047953');
  });

  test('якорь и параметры хвосту не мешают', () => {
    expect(commitSha('https://gl/x/-/commit/d0d726755c?view=parallel#note-1', undefined)).toBe('d0d726755c');
  });

  test('явный хеш главнее адреса', () => {
    expect(commitSha('https://gl/x/-/commit/abcdef1234', 'f06358d')).toBe('f06358d');
  });

  test('тот же коммит в адресе и явно — берётся более длинный хеш', () => {
    expect(commitSha('https://gl/x/-/commit/abcdef1', 'ABCDEF1234')).toBe('abcdef1234');
    expect(commitSha('https://gl/x/-/commit/abcdef1234', 'abcdef1')).toBe('abcdef1234');
  });

  test('когда хеша нет нигде — понятный отказ, а не пустая строка', () => {
    expect(status(() => commitSha('https://gl/x/merge_requests/12', undefined))).toBe(400);
  });
});
