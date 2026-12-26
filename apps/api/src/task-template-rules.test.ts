import { describe, expect, it } from 'vitest';
import { bugTemplateData, taskTemplateIdSchema } from './task-template-presets.js';
import { flattenTemplate, parseTaskTemplate, templateNodeData } from './task-template-rules.js';

describe('шаблон задачи с подзадачами', () => {
  it('проверяет системные ключи и не принимает встроенный шаблон в подзадаче', () => {
    for (const id of ['bug', 'spec', 'retro', 27]) expect(taskTemplateIdSchema.parse(id)).toBe(id);
    for (const id of [0, -1, 'other', '27']) expect(taskTemplateIdSchema.safeParse(id).success).toBe(false);
    expect(() => parseTaskTemplate({ title: 'ТЗ', children: [{ title: 'Баг', preset: 'bug' }] })).toThrow('основной задачи');
  });
  it('сохраняет четыре поля бага и проверяет обязательные шаги и ожидание', () => {
    const fields = { steps: 'Открыть', expected: 'Видна форма', actual: 'Пусто', evidence: 'Снимок' };
    expect(bugTemplateData({ ...fields, isBug: false })).toEqual({ ...fields, isBug: true });
    expect(() => bugTemplateData({ ...fields, steps: ' ' })).toThrow();
    expect(() => bugTemplateData({ ...fields, expected: '' })).toThrow();
  });
  it('создаёт дерево с независимыми неотмеченными чек-листами', () => {
    const template = parseTaskTemplate({ title: 'Поставка', checklist: ['Проверить договор'], children: [
      { title: 'Подготовить', checklist: ['Собрать'], children: [{ title: 'Уточнить' }] },
    ] });
    expect(flattenTemplate(template).map((node) => node.title)).toEqual(['Поставка', 'Подготовить', 'Уточнить']);
    expect(templateNodeData(template)).toEqual({ checklist: [{ text: 'Проверить договор', done: false }] });
    expect(templateNodeData(template.children[0]!)).toEqual({ checklist: [{ text: 'Собрать', done: false }] });
  });
  it('не принимает пустые имена и слишком глубокие/большие деревья', () => {
    expect(() => parseTaskTemplate({ title: ' ' })).toThrow();
    let deep: unknown = { title: 'Лист' };
    for (let i = 0; i < 12; i += 1) deep = { title: 'Ветка', children: [deep] };
    expect(() => parseTaskTemplate(deep)).toThrow('10 уровней');
    expect(() => parseTaskTemplate({ title: 'Корень', children: Array.from({ length: 101 }, () => ({ title: 'Задача' })) })).toThrow();
  });
});
