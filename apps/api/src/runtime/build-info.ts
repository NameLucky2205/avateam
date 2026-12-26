import { readFileSync } from 'node:fs';

/**
 * Какая сборка работает (#271). Файл build-info.json пишет задание выкладки
 * в CI ({ commit, builtAt }) — в корень дерева, рядом с package.json. Без
 * файла (локальный запуск, тесты) — null: «неизвестно», а не чужая сборка.
 */
export interface BuildInfo { commit: string | null; builtAt: string | null }

const SHA = /^[0-9a-f]{40}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

/** Разбор содержимого файла: всё, что не похоже на SHA и время UTC, отбрасывается. */
export function parseBuildInfo(text: string | null): BuildInfo {
  if (!text) return { commit: null, builtAt: null };
  try {
    const raw = JSON.parse(text) as { commit?: unknown; builtAt?: unknown };
    const commit = typeof raw.commit === 'string' && SHA.test(raw.commit) ? raw.commit : null;
    const builtAt = typeof raw.builtAt === 'string' && ISO.test(raw.builtAt) ? raw.builtAt : null;
    return { commit, builtAt };
  } catch {
    return { commit: null, builtAt: null };
  }
}

/** Прочитать build-info.json из корня дерева (один раз при старте процесса). */
export function readBuildInfo(rootUrl: URL): BuildInfo {
  let text: string | null = null;
  try { text = readFileSync(new URL('build-info.json', rootUrl), 'utf8'); } catch { /* файла нет — сборка неизвестна */ }
  return parseBuildInfo(text);
}
