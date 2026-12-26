// CLI-генератор docs/agent/mcp-tools.md из кода MCP (GitLab #459).
// Использование:
//   pnpm mcp:docs                            — пересобрать docs/agent/mcp-tools.md (ru)
//   pnpm mcp:docs:check                      — проверить, что файл на диске совпадает с кодом (CI)
//   tsx src/mcp/generate-reference.ts --locale en [--out path/to/mcp-tools.md]
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeLocale, registerLocaleCatalog, type Locale } from '@avateam/shared';
import { EN_CATALOG } from '@avateam/shared/i18n/en';
import { renderMcpReference } from './reference.js';

const here = dirname(fileURLToPath(import.meta.url));
const PRIVATE_MCP_DOCS_PATH = resolve(here, '../../../../docs/agent/mcp-tools.md');
const OSS_MCP_DOCS_PATH = resolve(here, '../../../../docs/mcp-tools.md');
export const MCP_DOCS_PATH = existsSync(PRIVATE_MCP_DOCS_PATH)
  ? PRIVATE_MCP_DOCS_PATH
  : existsSync(OSS_MCP_DOCS_PATH)
    ? OSS_MCP_DOCS_PATH
    : PRIVATE_MCP_DOCS_PATH;

function readFlagValue(argv: readonly string[], flag: string): string | null {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === flag && i + 1 < argv.length) return argv[i + 1]!;
    if (arg.startsWith(`${flag}=`)) return arg.slice(flag.length + 1);
  }
  return null;
}

function parseLocaleArg(argv: readonly string[], fallback: Locale): Locale {
  const raw = readFlagValue(argv, '--locale');
  if (raw == null) return fallback;
  const parsed = normalizeLocale(raw);
  if (!parsed) {
    console.error(`Unsupported --locale value "${raw}". Expected "ru" or "en".`);
    process.exit(1);
  }
  return parsed;
}

const argv = process.argv.slice(2);
const checkOnly = argv.includes('--check');
const outArg = readFlagValue(argv, '--out');
const targetPath = outArg ? resolve(process.cwd(), outArg) : MCP_DOCS_PATH;
const defaultLocale: Locale =
  !outArg && !existsSync(PRIVATE_MCP_DOCS_PATH) && existsSync(OSS_MCP_DOCS_PATH) ? 'en' : 'ru';
const locale = parseLocaleArg(argv, defaultLocale);

if (locale === 'en') {
  registerLocaleCatalog('en', EN_CATALOG);
}
const rendered = renderMcpReference(locale);

if (checkOnly) {
  let current = '';
  try {
    current = readFileSync(targetPath, 'utf8');
  } catch {
    console.error(`Не найден ${targetPath}. Запустите: pnpm mcp:docs`);
    process.exit(1);
  }
  if (current !== rendered) {
    console.error('Справочник docs/agent/mcp-tools.md разошёлся с кодом MCP. Запустите: pnpm mcp:docs');
    process.exit(1);
  }
  process.stdout.write('OK: docs/agent/mcp-tools.md актуален.\n');
} else {
  mkdirSync(dirname(targetPath), { recursive: true });
  writeFileSync(targetPath, rendered, 'utf8');
  process.stdout.write(`Обновлён ${targetPath} (${rendered.length} байт, locale=${locale}).\n`);
}
