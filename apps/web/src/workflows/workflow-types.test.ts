import { describe, expect, it } from 'vitest';
import {
  EVENTS,
  STEP_TYPES,
  configBool,
  configStr,
  defaultConfigFor,
  defaultValueForFieldType,
  eventLabel,
  fieldListOptions,
  isSettableField,
  newStep,
  parseNumberFieldInput,
  parseReferenceFieldInput,
  readCheckboxValue,
  readIfConditions,
  readMultilistValue,
  stepTypeMeta,
  triggerSummary,
  validateStep,
  validateWorkflowSteps,
  type WfEvent,
  type WfStep,
  type WfStepType,
} from './workflow-types';

describe('workflow-types (Phase 3 unified Сценарии)', () => {
  it('supports all 6 record_event trigger events with Russian labels', () => {
    const expected: WfEvent[] = [
      'created',
      'updated',
      'status_changed',
      'field_changed',
      'message_received',
      'sla_breached',
    ];
    expect(EVENTS.map((e) => e.value)).toEqual(expected);
    for (const ev of expected) {
      expect(eventLabel(ev)).not.toBe(ev);
      expect(eventLabel(ev).length).toBeGreaterThan(3);
    }
    expect(triggerSummary({ type: 'record_event', event: 'message_received', objectTypeKey: 'ticket' }))
      .toContain('Входящее сообщение');
    expect(triggerSummary({ type: 'record_event', event: 'sla_breached', objectTypeKey: 'ticket' }))
      .toContain('SLA');
  });

  it('supports all 9 step types including set_field, ai_draft_comment, channel_reply, and parentFromTrigger', () => {
    const expected: WfStepType[] = [
      'set_status',
      'set_field',
      'add_comment',
      'create_record',
      'http_request',
      'ai_agent',
      'ai_draft_comment',
      'channel_reply',
      'if',
    ];
    expect(STEP_TYPES.map((s) => s.value)).toEqual(expected);
    for (const type of expected) {
      expect(stepTypeMeta(type)?.label).toBeTruthy();
      expect(newStep(type).type).toBe(type);
    }

    expect(defaultConfigFor('set_field')).toEqual({ fieldKey: '', value: '' });
    expect(defaultConfigFor('ai_draft_comment')).toEqual({ prompt: '' });
    expect(defaultConfigFor('channel_reply')).toEqual({ text: '', useLastAiDraft: false });
    expect(defaultConfigFor('create_record')).toEqual({
      objectTypeKey: '',
      title: '',
      parentFromTrigger: false,
    });
  });

  it('reads config booleans safely', () => {
    expect(configBool({ parentFromTrigger: true }, 'parentFromTrigger')).toBe(true);
    expect(configBool({ parentFromTrigger: false }, 'parentFromTrigger')).toBe(false);
    expect(configBool({ parentFromTrigger: 'true' }, 'parentFromTrigger')).toBe(false);
    expect(configBool({}, 'useLastAiDraft')).toBe(false);
  });

  it('reads both structured config.conditions and legacy flat if-step config', () => {
    expect(readIfConditions({
      conditions: {
        logic: 'OR',
        items: [
          { field: 'status', op: 'eq', value: 'new' },
          { field: 'data.amount', op: 'gt', value: 1000 },
        ],
      },
    })).toEqual({
      logic: 'OR',
      items: [
        { field: 'status', op: 'eq', value: 'new' },
        { field: 'data.amount', op: 'gt', value: '1000' },
      ],
    });

    expect(readIfConditions({ field: 'title', op: 'contains', value: 'Срочно' })).toEqual({
      logic: 'AND',
      items: [{ field: 'title', op: 'contains', value: 'Срочно' }],
    });
  });

  it('validates required step fields including nested if.then branches', () => {
    expect(validateStep({ id: 's1', type: 'set_status', config: { statusKey: '' } })).toContain('Укажите новый статус');
    expect(validateStep({ id: 's2', type: 'set_field', config: { fieldKey: '  ' } })).toContain('Укажите поле для изменения');
    expect(validateStep({ id: 's3', type: 'add_comment', config: { text: '' } })).toContain('Введите текст комментария');
    expect(validateStep({ id: 's4', type: 'http_request', config: { url: '' } })).toContain('Укажите URL для HTTP-запроса');
    expect(validateStep({ id: 's5', type: 'http_request', config: { url: 'ftp://example.com' } })).toContain('URL должен начинаться с http:// или https://');
    expect(validateStep({ id: 's6', type: 'http_request', config: { url: 'https://example.com/hook' } })).toEqual([]);
    expect(validateStep({ id: 's7', type: 'ai_agent', config: { prompt: '' } })).toContain('Введите промпт для ИИ-агента');
    expect(validateStep({ id: 's8', type: 'create_record', config: { objectTypeKey: 'task', title: 'Задача', assigneeIds: '', dueAt: '' } })).toHaveLength(2);
    expect(validateStep({ id: 's9', type: 'notify' as unknown as WfStepType, config: { text: '' } })).toContain('Введите текст уведомления');
    expect(validateStep({ id: 's10', type: 'send_email' as unknown as WfStepType, config: { subject: '', text: '' } })).toEqual([
      'Укажите тему письма',
      'Введите текст письма',
    ]);

    const tree: WfStep[] = [
      {
        id: 'branch-1',
        type: 'if',
        config: { conditions: { logic: 'AND', items: [{ field: 'status', op: 'eq', value: 'new' }] } },
        then: [{ id: 'child-1', type: 'http_request', config: { url: '' } }],
      },
    ];
    const res = validateWorkflowSteps(tree);
    expect(res.byStepId['branch-1']).toBeUndefined();
    expect(res.byStepId['child-1']).toEqual(['Укажите URL для HTTP-запроса']);
    expect(res.messages).toEqual(['Шаг #1.1 (HTTP-запрос): Укажите URL для HTTP-запроса']);
  });

  it('#560 filters settable fields and parses typed set_field values cleanly', () => {
    expect(isSettableField({ key: 'flag', name: 'Флажок', type: 'checkbox' })).toBe(true);
    expect(isSettableField({ key: 'ref', name: 'Контакт', type: 'contact' })).toBe(true);
    expect(isSettableField({ key: 'tags', name: 'Теги', type: 'multilist' })).toBe(true);
    expect(isSettableField({ key: 'formula', name: 'Расчёт', type: 'calc' })).toBe(false);
    expect(isSettableField({ key: 'addr', name: 'Адрес', type: 'address' })).toBe(false);

    expect(fieldListOptions({ key: 'tags', name: 'Теги', type: 'multilist', options: { values: ['a', 'b'] } }))
      .toEqual(['a', 'b']);
    expect(defaultValueForFieldType('checkbox')).toBe(true);
    expect(defaultValueForFieldType('multilist')).toEqual([]);
    expect(defaultValueForFieldType('string')).toBe('');

    expect(readCheckboxValue(true)).toBe('true');
    expect(readCheckboxValue(false)).toBe('false');
    expect(readCheckboxValue('true')).toBe('true');
    expect(readCheckboxValue('нет')).toBe('false');
    expect(readCheckboxValue('')).toBe('');

    expect(readMultilistValue(['a', 'b'])).toEqual(['a', 'b']);
    expect(readMultilistValue('a, b')).toEqual(['a', 'b']);
    expect(readMultilistValue('["x","y"]')).toEqual(['x', 'y']);
    expect(readMultilistValue('')).toEqual([]);

    expect(parseReferenceFieldInput('42')).toBe(42);
    expect(parseReferenceFieldInput('{{id}}')).toBe('{{id}}');
    expect(parseReferenceFieldInput('')).toBe('');

    expect(parseNumberFieldInput('100')).toBe(100);
    expect(parseNumberFieldInput('12.5')).toBe(12.5);
    expect(parseNumberFieldInput('12.')).toBe('12.');
    expect(parseNumberFieldInput('12.0')).toBe('12.0');
    expect(configStr({ value: ['a', 'b'] }, 'value')).toBe('a, b');
  });
});
