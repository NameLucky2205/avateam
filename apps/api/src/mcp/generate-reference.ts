// CLI-генератор docs/agent/mcp-tools.md из кода MCP (GitLab #459).
// Использование:
//   pnpm mcp:docs          — пересобрать docs/agent/mcp-tools.md
//   pnpm mcp:docs:check    — проверить, что файл на диске совпадает с кодом (CI)
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderMcpReference } from './reference.js';

const here = dirname(fileURLToPath(import.meta.url));
const PRIVATE_MCP_DOCS_PATH = resolve(here, '../../../../docs/agent/mcp-tools.md');
const OSS_MCP_DOCS_PATH = resolve(here, '../../../../docs/mcp-tools.md');
export const MCP_DOCS_PATH = existsSync(PRIVATE_MCP_DOCS_PATH)
  ? PRIVATE_MCP_DOCS_PATH
  : existsSync(OSS_MCP_DOCS_PATH)
    ? OSS_MCP_DOCS_PATH
    : PRIVATE_MCP_DOCS_PATH;

const checkOnly = process.argv.includes('--check');
const rendered = renderMcpReference();

if (checkOnly) {
  let current = '';
  try {
    current = readFileSync(MCP_DOCS_PATH, 'utf8');
  } catch {
    console.error(`Не найден ${MCP_DOCS_PATH}. Запустите: pnpm mcp:docs`);
    process.exit(1);
  }
  if (current !== rendered) {
    console.error('Справочник docs/agent/mcp-tools.md разошёлся с кодом MCP. Запустите: pnpm mcp:docs');
    process.exit(1);
  }
  process.stdout.write('OK: docs/agent/mcp-tools.md актуален.\n');
} else {
  mkdirSync(dirname(MCP_DOCS_PATH), { recursive: true });
  writeFileSync(MCP_DOCS_PATH, rendered, 'utf8');
  process.stdout.write(`Обновлён ${MCP_DOCS_PATH} (${rendered.length} байт).\n`);
}
