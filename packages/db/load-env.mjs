// Zero-dependency .env loader for DB CLI scripts.
// Reads the repository root `.env` if present and NEVER overwrites already-set
// environment variables (explicit shell/CI/container env always wins).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export const ROOT_ENV_PATH = fileURLToPath(new URL('../../.env', import.meta.url));

function parseDoubleQuoted(raw) {
  let out = '';
  let i = 1; // skip opening '"'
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
    out += ch;
    i += 1;
  }
  // Unterminated quote: return content stripped of leading quote.
  return out;
}

function parseSingleQuoted(raw) {
  const end = raw.indexOf("'", 1);
  return end === -1 ? raw.slice(1) : raw.slice(1, end);
}

function parseUnquoted(raw) {
  // Strip inline comment only when preceded by whitespace (preserves `#` in URLs/colors).
  const commentIdx = raw.search(/\s+#/);
  const cleaned = commentIdx === -1 ? raw : raw.slice(0, commentIdx);
  return cleaned.trim();
}

/**
 * Parse `.env` text into a plain key-value object.
 * Supports blank lines, `#` comments, `export KEY=VALUE`, single/double quotes,
 * inline comments on unquoted values, CRLF line endings, and UTF-8 BOM.
 */
export function parseEnv(content) {
  const result = {};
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
    let value;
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
 * Load variables from `envPath` into `targetEnv` without overwriting keys
 * that are already defined in `targetEnv`. Silently skips missing files.
 */
export function loadEnvFile(envPath = ROOT_ENV_PATH, targetEnv = process.env) {
  let content;
  try {
    content = readFileSync(envPath, 'utf8');
  } catch (err) {
    if (err && typeof err === 'object' && err.code === 'ENOENT') {
      return { loaded: false, path: envPath, applied: [] };
    }
    throw err;
  }

  const parsed = parseEnv(content);
  const applied = [];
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
export function loadRootEnv(targetEnv = process.env) {
  return loadEnvFile(ROOT_ENV_PATH, targetEnv);
}
