import { afterEach, describe, expect, it } from 'vitest';
import { registerLocaleCatalog, setLocaleProvider } from '@avateam/shared';
import { EN_CATALOG } from '@avateam/shared/i18n/en';
import { requestLocale, runWithLocale } from '../client-locale.js';
import { tools } from './tools.js';
import { IDEMPOTENCY_KEY_SCHEMA } from './idempotency.js';
import { localizeSchemaDescriptions, toolListEntry } from './routes.js';
import { renderMcpReference } from './reference.js';

describe('MCP toolListEntry recursive description localization', () => {
  afterEach(() => {
    registerLocaleCatalog('en', EN_CATALOG);
    setLocaleProvider(null);
  });

  it('recursively localizes description fields in EN without mutating tools.ts or IDEMPOTENCY_KEY_SCHEMA', () => {
    const createTool = tools.find((item) => item.name === 'create_record');
    expect(createTool).toBeDefined();
    const originalToolDesc = createTool!.description;
    const originalSchemaSnapshot = JSON.stringify(createTool!.inputSchema);
    const originalIdempotencyDesc = IDEMPOTENCY_KEY_SCHEMA.description;

    const titleProp = (createTool!.inputSchema.properties as Record<string, { description?: string }>).title;
    const originalTitleDesc = titleProp?.description;
    expect(typeof originalTitleDesc).toBe('string');

    registerLocaleCatalog('en', {
      ...EN_CATALOG,
      [originalToolDesc]: 'Create a new workspace record',
      [originalTitleDesc!]: 'Record title',
      [originalIdempotencyDesc]: 'Idempotency key (24h TTL)',
    });
    setLocaleProvider(() => requestLocale());

    const enEntry = runWithLocale('en', () => toolListEntry(createTool!));
    expect(enEntry.description).toBe('Create a new workspace record');
    const enProps = enEntry.inputSchema.properties as Record<string, { description?: string }>;
    expect(enProps.title?.description).toBe('Record title');
    expect(enProps.idempotencyKey?.description).toBe('Idempotency key (24h TTL)');

    // Source definitions in tools.ts and IDEMPOTENCY_KEY_SCHEMA must stay 100% untouched
    expect(createTool!.description).toBe(originalToolDesc);
    expect(JSON.stringify(createTool!.inputSchema)).toBe(originalSchemaSnapshot);
    expect(IDEMPOTENCY_KEY_SCHEMA.description).toBe(originalIdempotencyDesc);

    // Russian requests return original descriptions untouched
    const ruEntry = runWithLocale('ru', () => toolListEntry(createTool!));
    expect(ruEntry.description).toBe(originalToolDesc);
    const ruProps = ruEntry.inputSchema.properties as Record<string, { description?: string }>;
    expect(ruProps.title?.description).toBe(originalTitleDesc);
    expect(ruProps.idempotencyKey?.description).toBe(originalIdempotencyDesc);
  });

  it('handles deeply nested objects and arrays in localizeSchemaDescriptions immutably', () => {
    registerLocaleCatalog('en', {
      'Верхний уровень': 'Top level',
      'Вложенное поле': 'Nested field',
      'Элемент массива': 'Array item',
    });
    const schema = {
      type: 'object',
      description: 'Верхний уровень',
      properties: {
        nested: {
          type: 'object',
          description: 'Вложенное поле',
          oneOf: [{ type: 'string', description: 'Элемент массива' }],
        },
      },
    };
    const localized = localizeSchemaDescriptions(schema, 'en');
    expect(localized).toEqual({
      type: 'object',
      description: 'Top level',
      properties: {
        nested: {
          type: 'object',
          description: 'Nested field',
          oneOf: [{ type: 'string', description: 'Array item' }],
        },
      },
    });
    expect(schema.description).toBe('Верхний уровень');
    expect(schema.properties.nested.description).toBe('Вложенное поле');
    expect(schema.properties.nested.oneOf[0]!.description).toBe('Элемент массива');
  });

  it('renders localized EN markdown via renderMcpReference("en") without altering Russian output', () => {
    const ruDoc = renderMcpReference('ru');
    expect(ruDoc).toContain('# Справочник инструментов MCP');
    expect(ruDoc).toContain('| Инструмент | Режим | Доступ ключа | Защита | Назначение |');

    const createTool = tools.find((item) => item.name === 'create_record')!;
    registerLocaleCatalog('en', {
      ...EN_CATALOG,
      'Справочник инструментов MCP': 'MCP Tools Reference',
      'Инструмент': 'Tool',
      'Режим': 'Mode',
      'Доступ ключа': 'Key access',
      'Защита': 'Safety',
      'Назначение': 'Purpose',
      'Записи и задачи: поиск, чтение, правка': 'Records & Tasks: search, read, edit',
      [createTool.description]: 'Create a new workspace record',
    });

    const enDoc = renderMcpReference('en');
    expect(enDoc).toContain('# MCP Tools Reference');
    expect(enDoc).toContain('| Tool | Mode | Key access | Safety | Purpose |');
    expect(enDoc).toContain('### Records & Tasks: search, read, edit');
    expect(enDoc).toContain('Create a new workspace record');
    // Default renderMcpReference() still returns Russian verbatim
    expect(renderMcpReference()).toBe(ruDoc);
  });
});
