// Zero-dependency root `.env` loader for API & worker entrypoints.
// Reads `<repoRoot>/.env` if present and never overwrites variables that are
// already set in the process environment.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

// Both `apps/api/src/runtime/load-env.ts` and `apps/api/dist/runtime/load-env.js`
// sit four levels below the repository root.
export const ROOT_ENV_PATH = fileURLToPath(new URL('../../../../.env', import.meta.url));

export interface LoadEnvResult {
  loaded: boolean;
  path: string;
  applied: string[];
}

function parseDoubleQuoted(raw: string): string {
  let out = '';
  let i = 1;
  while (i < raw.length) {
    const ch = raw[i];
    if (ch === '\\' && i + 1 < raw.length) {
      const next = raw[i + 1];
      if (next === 'n') out += '\n';
      else if (next === 'r') out += '\r';
      else if (next === 't') out += '\t';
      else if (next === '"' || next === '\\') out += next;
      else out += `\\${next}`;
      i += 2;
      continue;
    }
    if (ch === '"') return out;
    out += ch ?? '';
    i += 1;
  }
  return out;
}

function parseSingleQuoted(raw: string): string {
  const end = raw.indexOf("'", 1);
  return end === -1 ? raw.slice(1) : raw.slice(1, end);
}

function parseUnquoted(raw: string): string {
  const commentIdx = raw.search(/\s+#/);
  const cleaned = commentIdx === -1 ? raw : raw.slice(0, commentIdx);
  return cleaned.trim();
}

/** Parse `.env` text into a plain key-value record. */
export function parseEnv(content: string): Record<string, string> {
  const result: Record<string, string> = {};
  const normalized = content.replace(/^\uFEFF/, '');
  for (const rawLine of normalized.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    const withoutExport = line.startsWith('export ')
      ? line.slice('export '.length).trimStart()
      : line;

    const eqIdx = withoutExport.indexOf('=');
    if (eqIdx === -1) continue;

    const key = withoutExport.slice(0, eqIdx).trim();
    if (!KEY_RE.test(key)) continue;

    const rawVal = withoutExport.slice(eqIdx + 1).trim();
    let value: string;
    if (rawVal.length === 0) {
      value = '';
    } else if (rawVal[0] === '"') {
      value = parseDoubleQuoted(rawVal);
    } else if (rawVal[0] === "'") {
      value = parseSingleQuoted(rawVal);
    } else {
      value = parseUnquoted(rawVal);
    }

    result[key] = value;
  }
  return result;
}

/**
 * Load `.env` from `envPath` into `targetEnv` without overwriting keys already
 * set on `targetEnv`. Missing files are silently skipped.
 */
export function loadEnvFile(
  envPath: string = ROOT_ENV_PATH,
  targetEnv: NodeJS.ProcessEnv = process.env,
): LoadEnvResult {
  let content: string;
  try {
    content = readFileSync(envPath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
      return { loaded: false, path: envPath, applied: [] };
    }
    throw err;
  }

  const parsed = parseEnv(content);
  const applied: string[] = [];
  for (const [key, value] of Object.entries(parsed)) {
    if (Object.prototype.hasOwnProperty.call(targetEnv, key) && targetEnv[key] !== undefined) {
      continue;
    }
    targetEnv[key] = value;
    applied.push(key);
  }
  return { loaded: true, path: envPath, applied };
}

/** Load repository root `.env` into `targetEnv` (defaults to `process.env`). */
export function loadRootEnv(targetEnv: NodeJS.ProcessEnv = process.env): LoadEnvResult {
  return loadEnvFile(ROOT_ENV_PATH, targetEnv);
}
