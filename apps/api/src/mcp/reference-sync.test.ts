// Проверка CI (GitLab #459): docs/agent/mcp-tools.md обязан совпадать с живым кодом MCP,
// а все инструменты из агентских сценариев и реестра tools.ts должны существовать и входить в каталог ключей.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { registerLocaleCatalog } from '@avateam/shared';
import { EN_CATALOG } from '@avateam/shared/i18n/en';
import { findTool, tools } from './tools.js';
import { keyToolCatalog } from './key-policy.js';
import { MCP_AGENT_SCENARIOS, renderMcpReference } from './reference.js';

const here = dirname(fileURLToPath(import.meta.url));
const PRIVATE_DOCS_PATH = resolve(here, '../../../../docs/agent/mcp-tools.md');
const OSS_DOCS_PATH = resolve(here, '../../../../docs/mcp-tools.md');
const isOssDocs = !existsSync(PRIVATE_DOCS_PATH) && existsSync(OSS_DOCS_PATH);
const DOCS_PATH = isOssDocs ? OSS_DOCS_PATH : PRIVATE_DOCS_PATH;

describe('автосправочник MCP (GitLab #459)', () => {
  it('в реестре tools нет дублирующихся имён и каждый инструмент входит в каталог политики ключей', () => {
    const names = tools.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);

    const catalogNames = new Set(keyToolCatalog().map((e) => e.name));
    for (const name of names) {
      expect(catalogNames.has(name), `Инструмент "${name}" отсутствует в keyToolCatalog()`).toBe(true);
    }
  });

  it('все инструменты из коротких сценариев для агентов реально зарегистрированы в tools.ts', () => {
    expect(MCP_AGENT_SCENARIOS.length).toBeGreaterThanOrEqual(3);
    for (const scenario of MCP_AGENT_SCENARIOS) {
      expect(scenario.steps.length).toBeGreaterThan(0);
      for (const step of scenario.steps) {
        expect(findTool(step.tool), `Сценарий "${scenario.id}" ссылается на несуществующий инструмент "${step.tool}"`).not.toBeNull();
      }
    }
  });

  it('docs/agent/mcp-tools.md актуален и совпадает с renderMcpReference() (иначе запустите: pnpm mcp:docs)', () => {
    const onDisk = readFileSync(DOCS_PATH, 'utf8');
    if (isOssDocs) registerLocaleCatalog('en', EN_CATALOG);
    const expected = renderMcpReference(isOssDocs ? 'en' : 'ru');
    expect(onDisk, 'docs/agent/mcp-tools.md устарел — пересоберите командой: pnpm mcp:docs').toBe(expected);
  });
});
