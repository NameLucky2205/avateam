// Ключ задач проекта (GitLab #372): правила, подбор из названия и разбор ссылок.
import { describe, expect, it } from 'vitest';
import {
  normalizeProjectKey, projectKeyProblem, projectKeysOfRecords, projectTaskKey, suggestProjectKey, taskKeyFormatter,
} from './project-key.js';
import { formatBlockerClosedMessage } from './blocker-notify.js';
import { formatSeveritySlaBreachText, formatSeveritySlaWarningText } from './severity-sla-worker.js';
import { normalizeProjectCodeInput } from './project-code.js';
import { parseMrRefs, parseTaskRefs, refsOfCommit } from '../integrations/gitlab-refs.js';

describe('ключ проекта: правила', () => {
  it('приводит к заглавным, пустое — нет ключа', () => {
    expect(normalizeProjectKey(' kz ')).toBe('KZ');
    expect(normalizeProjectKey('')).toBeNull();
    expect(normalizeProjectKey(null)).toBeNull();
  });

  it('2–6 латинских букв и цифр с буквы; системные ключи не выдаются', () => {
    for (const ok of ['KZ', 'AVR', 'KZ2', 'ABCDEF']) expect(projectKeyProblem(ok)).toBeNull();
    for (const bad of ['K', '1KZ', 'ABCDEFG', 'КЗ', 'K-Z', 'kz']) expect(projectKeyProblem(bad)).toMatch(/латинских/);
    expect(projectKeyProblem('AVA')).toMatch(/занят системой/);
    expect(projectKeyProblem('TASK')).toMatch(/занят системой/);
  });

  it('задача показывается с ключом проекта, без него — с общим AVA', () => {
    expect(projectTaskKey(60408, 'KZ')).toBe('KZ-60408');
    expect(projectTaskKey(60408, null)).toBe('AVA-60408');
    expect(projectTaskKey(60408, 'не ключ')).toBe('AVA-60408');
  });
});

describe('ключ проекта: подбор из названия', () => {
  it('несколько слов — первые буквы, русские названия — латиницей', () => {
    expect(suggestProjectKey('Проектный офис')).toBe('PO');
    expect(suggestProjectKey('КластерЗадач')).toBe('KZ');
    expect(suggestProjectKey('КластерЗадач (App)')).toBe('KZA');
    expect(suggestProjectKey('Go To Market')).toBe('GTM');
  });

  it('одно слово — первая буква и согласные; AVA занят системой', () => {
    expect(suggestProjectKey('PLATFORM')).toBe('PLT');
    expect(suggestProjectKey('Tyreman')).toBe('TRM');
    expect(suggestProjectKey('Ава')).toBe('AVA2');
  });

  it('занятый ключ получает цифру; название без букв ключа не даёт', () => {
    expect(suggestProjectKey('Проектный офис', ['PO'])).toBe('PO2');
    expect(suggestProjectKey('Проектный офис', ['po', 'PO2'])).toBe('PO3');
    expect(suggestProjectKey('2026 !!!')).toBeNull();
    expect(suggestProjectKey('')).toBeNull();
  });

  it('подобранный ключ всегда проходит правила', () => {
    for (const name of ['Я', 'Ёж', 'СУН (PoC)', '100 лет', 'Пилот Энергосбыт', 'CoreApp', 'X']) {
      const key = suggestProjectKey(name);
      if (key !== null) expect(projectKeyProblem(key), `${name} → ${key}`).toBeNull();
    }
  });
});

describe('настройка проекта: ключ в запросе', () => {
  it('нет поля — ключ не трогаем; null и пустая строка — снять; значение — заглавными', () => {
    expect('taskKey' in normalizeProjectCodeInput({ kind: 'internal' })).toBe(false);
    expect(normalizeProjectCodeInput({ taskKey: null }).taskKey).toBeNull();
    expect(normalizeProjectCodeInput({ taskKey: '  ' }).taskKey).toBeNull();
    expect(normalizeProjectCodeInput({ taskKey: 'kz' }).taskKey).toBe('KZ');
  });

  it('негодный и системный ключ — ошибка', () => {
    expect(() => normalizeProjectCodeInput({ taskKey: 'ava' })).toThrow(/занят системой/);
    expect(() => normalizeProjectCodeInput({ taskKey: 'ключ' })).toThrow(/латинских/);
  });
});

describe('настройка проекта: родительский проект в запросе', () => {
  it('нет поля — не трогаем; null — верхний уровень; число — родитель', () => {
    expect('parentId' in normalizeProjectCodeInput({ kind: 'internal' })).toBe(false);
    expect(normalizeProjectCodeInput({ parentId: null }).parentId).toBeNull();
    expect(normalizeProjectCodeInput({ parentId: 12 }).parentId).toBe(12);
  });

  it('не число и не положительное — ошибка', () => {
    for (const bad of [0, -1, 1.5, 'abc', {}]) {
      expect(() => normalizeProjectCodeInput({ parentId: bad })).toThrow(/родительский/);
    }
  });
});

describe('настройка проекта: описание и заказчик в запросе', () => {
  it('нет полей — не трогаем; текст обрезается по краям; null — пусто', () => {
    const none = normalizeProjectCodeInput({ kind: 'internal' });
    expect('summary' in none || 'customer' in none).toBe(false);
    expect(normalizeProjectCodeInput({ summary: '  Пилот  ', customer: ' ООО Ромашка ' }))
      .toMatchObject({ summary: 'Пилот', customer: 'ООО Ромашка' });
    expect(normalizeProjectCodeInput({ summary: null, customer: '' })).toMatchObject({ summary: '', customer: '' });
  });

  it('слишком длинный текст и не текст — ошибка', () => {
    expect(() => normalizeProjectCodeInput({ summary: 'я'.repeat(1001) })).toThrow(/Описание проекта/);
    expect(() => normalizeProjectCodeInput({ customer: 'я'.repeat(201) })).toThrow(/Заказчик/);
    expect(() => normalizeProjectCodeInput({ summary: 12 })).toThrow(/нужен текст/);
    expect(normalizeProjectCodeInput({ summary: 'я'.repeat(1000) }).summary).toHaveLength(1000);
  });
});

describe('ссылки на задачи с ключом проекта', () => {
  const keys = ['KZ', 'KZ2', 'PO'];

  it('KZ-60408 — та же запись, что AVA-60408; без списка ключей ничего не меняется', () => {
    expect(parseTaskRefs('KZ-60408 поправил вход', keys)).toMatchObject([{ raw: 'KZ-60408', recordId: 60408 }]);
    expect(parseTaskRefs('AVA-60408 поправил вход', keys)).toMatchObject([{ raw: 'AVA-60408', recordId: 60408 }]);
    expect(parseTaskRefs('KZ-60408 поправил вход')).toEqual([]);
    expect(parseTaskRefs('KZ-60408 поправил вход', [])).toEqual([]);
  });

  it('оба написания одной задачи схлопываются; закрывающее слово сохраняется', () => {
    const refs = parseTaskRefs('AVA-12 и ещё fixes kz-12', keys);
    expect(refs).toHaveLength(1);
    expect(refs[0]).toMatchObject({ recordId: 12, resolving: true });
  });

  it('длинный ключ не читается как короткий; чужие сочетания ссылками не становятся', () => {
    expect(parseTaskRefs('KZ2-7 готово', keys)).toMatchObject([{ raw: 'KZ2-7', recordId: 7 }]);
    expect(parseTaskRefs('кодировка UTF-8, стандарт ISO-9001, CVE-2024', keys)).toEqual([]);
    expect(parseTaskRefs('XKZ-5 и KZ-5x', keys)).toEqual([]);
  });

  it('негодные «ключи» в списке не ломают разбор', () => {
    expect(parseTaskRefs('AVA-3 и PO-4', ['PO', '.*', 'a|b', ''])).toMatchObject([{ recordId: 3 }, { recordId: 4 }]);
    expect(parseTaskRefs('что угодно-5', ['.*'])).toEqual([]);
  });

  it('ключ проекта в ветке MR и в коммите', () => {
    expect(parseMrRefs({ title: 'Вход', description: '', source_branch: 'feature/PO-77-login' }, keys))
      .toMatchObject([{ recordId: 77, resolving: true }]);
    expect(parseMrRefs({ title: 'Вход', description: '', source_branch: 'feature/PO-77-login' })).toEqual([]);
    expect(refsOfCommit({ title: 'fix: KZ-9 вход', message: '' }, keys)).toMatchObject([{ recordId: 9 }]);
  });
});

describe('ключ проекта в выгрузках, отчётах и уведомлениях', () => {
  const db = (rows: unknown[] | Error) => ({
    calls: [] as unknown[][],
    async query(_sql: string, values?: unknown[]) {
      this.calls.push(values ?? []);
      if (rows instanceof Error) throw rows;
      return { rows };
    },
  });

  it('пачка записей: один запрос, записи без ключа проекта остаются с общим', async () => {
    const source = db([{ id: '10', task_key: 'KZ' }, { id: 12, task_key: null }]);
    const keys = await projectKeysOfRecords([10, 11, 10, 12, 0, Number.NaN], 1, source);
    expect(source.calls).toEqual([[1, [10, 11, 12]]]);
    const keyOf = taskKeyFormatter(keys);
    expect([keyOf(10), keyOf(11), keyOf(12)]).toEqual(['KZ-10', 'AVA-11', 'AVA-12']);
  });

  it('пустой список базу не трогает; старая схема без колонки не роняет выгрузку', async () => {
    const idle = db([]);
    expect((await projectKeysOfRecords([], 1, idle)).size).toBe(0);
    expect(idle.calls).toEqual([]);
    const old = db(Object.assign(new Error('no column'), { code: '42703' }));
    expect((await projectKeysOfRecords([5], 1, old)).size).toBe(0);
    await expect(projectKeysOfRecords([5], 1, db(new Error('сеть')))).rejects.toThrow('сеть');
  });

  it('уведомления называют задачу ключом её проекта, без него — как раньше', () => {
    expect(formatSeveritySlaWarningText('P1', 7, 'Отчёт', 'KZ')).toContain('задачи KZ-7 ');
    expect(formatSeveritySlaBreachText('P1', 7, 'Отчёт', 'KZ')).toContain('задаче KZ-7');
    expect(formatSeveritySlaBreachText('P1', 7, 'Отчёт')).toContain('задаче AVA-7');
    const blocker = { id: 7, title: 'Блокер' };
    const dependent = { id: 8, title: 'Ждёт' };
    expect(formatBlockerClosedMessage(blocker, dependent, 0, 'KZ')).toContain('Блокер KZ-7 ');
    expect(formatBlockerClosedMessage(blocker, dependent, 0)).toContain('Блокер AVA-7 ');
  });
});
