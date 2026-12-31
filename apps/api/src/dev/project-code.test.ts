// Продукт и код проекта (GitLab #358): приведение настроек к непротиворечивому виду.
import { describe, expect, it } from 'vitest';
import { normalizeExternalRepoUrl, normalizeProjectCodeInput, normalizeProjectParentId } from './project-code.js';

describe('настройка кода проекта', () => {
  it('пустая настройка — не продукт, «не указано», без репозиториев', () => {
    expect(normalizeProjectCodeInput({})).toEqual({ kind: null, isProduct: false, codeMode: null, externalUrl: '', repoIds: [] });
  });

  it('продукт с кодом в нашем GitLab: репозитории без повторов, внешняя ссылка не хранится', () => {
    expect(normalizeProjectCodeInput({
      isProduct: true, codeMode: 'gitlab', repoIds: [3, 1, 3], externalUrl: 'https://github.com/a/b',
    })).toEqual({ kind: 'internal', isProduct: true, codeMode: 'gitlab', externalUrl: '', repoIds: [3, 1] });
  });

  it('код снаружи: нужна ссылка, свои репозитории не хранятся', () => {
    expect(normalizeProjectCodeInput({ codeMode: 'external', externalUrl: ' https://github.com/a/b/ ', repoIds: [2] }))
      .toEqual({ kind: null, isProduct: false, codeMode: 'external', externalUrl: 'https://github.com/a/b', repoIds: [] });
    expect(() => normalizeProjectCodeInput({ codeMode: 'external' })).toThrow('Укажите ссылку');
  });

  it('продукт без кода — нормальное состояние, но репозиториев у него быть не может', () => {
    expect(normalizeProjectCodeInput({ isProduct: true, codeMode: 'none' }))
      .toEqual({ kind: 'internal', isProduct: true, codeMode: 'none', externalUrl: '', repoIds: [] });
    expect(() => normalizeProjectCodeInput({ codeMode: 'none', repoIds: [1] })).toThrow('без кода');
    expect(() => normalizeProjectCodeInput({ codeMode: 'none', externalUrl: 'https://x.test/a' })).toThrow('без кода');
  });

  it('«не указано» сохраняет то, что человек уже ввёл', () => {
    expect(normalizeProjectCodeInput({ codeMode: null, repoIds: [5], externalUrl: 'https://x.test/a' }))
      .toEqual({ kind: null, isProduct: false, codeMode: null, externalUrl: 'https://x.test/a', repoIds: [5] });
  });

  it('отклоняет неизвестный режим и негодные номера репозиториев', () => {
    expect(() => normalizeProjectCodeInput({ codeMode: 'svn' })).toThrow('Где код');
    expect(() => normalizeProjectCodeInput({ repoIds: [0] })).toThrow('список репозиториев');
    expect(() => normalizeProjectCodeInput({ repoIds: ['1'] })).toThrow('список репозиториев');
    expect(() => normalizeProjectCodeInput(null)).toThrow();
  });

  it('внешняя ссылка: только http(s), без логина и пароля', () => {
    expect(normalizeExternalRepoUrl('')).toBe('');
    expect(normalizeExternalRepoUrl(undefined)).toBe('');
    expect(normalizeExternalRepoUrl('https://gitverse.ru/team/app')).toBe('https://gitverse.ru/team/app');
    expect(() => normalizeExternalRepoUrl('ssh://git@host/x')).toThrow('http');
    expect(() => normalizeExternalRepoUrl('https://user:secret@host.test/x')).toThrow('логина и пароля');
    expect(() => normalizeExternalRepoUrl('https://host.test/a b')).toThrow('Неверная ссылка');
    expect(() => normalizeExternalRepoUrl('javascript:alert(1)')).toThrow();
  });

  it('тип проекта: внутренний и внешний; старая галочка читается как внутренний; чужое значение — ошибка', () => {
    expect(normalizeProjectCodeInput({ kind: 'external' })).toMatchObject({ kind: 'external', isProduct: false });
    expect(normalizeProjectCodeInput({ kind: 'internal' })).toMatchObject({ kind: 'internal', isProduct: true });
    // Новый клиент снял тип: старая галочка в том же запросе его не возвращает.
    expect(normalizeProjectCodeInput({ kind: null, isProduct: true })).toMatchObject({ kind: null, isProduct: false });
    expect(normalizeProjectCodeInput({ isProduct: true })).toMatchObject({ kind: 'internal', isProduct: true });
    expect(() => normalizeProjectCodeInput({ kind: 'product' })).toThrow(/Тип проекта/);
  });

  it('заказчик как связь (GitLab #372): без поля не трогается, null снимает, нечисловой id отклоняется', () => {
    expect('customerId' in normalizeProjectCodeInput({})).toBe(false);
    expect(normalizeProjectCodeInput({ customerId: 42 })).toMatchObject({ customerId: 42 });
    expect(normalizeProjectCodeInput({ customerId: null })).toMatchObject({ customerId: null });
    for (const bad of [0, -3, 1.5, 'abc', '42', true, [42], Number.NaN, {}]) {
      expect(() => normalizeProjectCodeInput({ customerId: bad })).toThrow(/заказчик/i);
    }
  });

  it('родительский проект (#734): принимает число, положительную числовую строку и null; отклоняет булевы, массивы и нечисла', () => {
    expect(normalizeProjectParentId(null)).toBeNull();
    expect(normalizeProjectParentId(42)).toBe(42);
    expect(normalizeProjectParentId('42')).toBe(42);
    expect(normalizeProjectParentId(' 42 ')).toBe(42);
    expect(normalizeProjectCodeInput({ parentId: '42' })).toMatchObject({ parentId: 42 });
    expect(normalizeProjectCodeInput({ parentId: null })).toMatchObject({ parentId: null });
    for (const bad of [0, -1, 1.5, '', '0', '042', '-5', '1.5', '1e2', 'abc', true, false, [42], {}, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => normalizeProjectParentId(bad)).toThrow(/родительский проект/i);
      expect(() => normalizeProjectCodeInput({ parentId: bad })).toThrow(/родительский проект/i);
    }
  });
});
