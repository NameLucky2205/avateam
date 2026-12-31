#!/usr/bin/env node
// Генерация описания GitLab Release из CHANGELOG.md для тега vX.Y.Z (веха 0.13.0).
//
// Использование:
//   node tools/release-notes.mjs --tag v0.13.0 [--changelog CHANGELOG.md] [--out release-notes.md]
//
// Если в CHANGELOG.md есть раздел для версии X.Y.Z, берётся он; иначе формируется
// аккуратная сводка с диапазоном коммитов (без падения конвейера и без утечки секретов).

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';

export const SEMVER_TAG_RE = /^v\d+\.\d+\.\d+(?:-(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*)?$/;

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Проверить формат релизного тега `vX.Y.Z` (или prerelease `vX.Y.Z-rc.N`) и сверить с версией из `package.json`.
 * Несовпадение с `package.json` возвращает предупреждение (`warning`), но не блокирует сборку.
 */
export function validateReleaseTag(tag, pkgVersion) {
  if (typeof tag !== 'string' || !SEMVER_TAG_RE.test(tag.trim())) {
    return {
      ok: false,
      error: `Неверный формат тега «${String(tag ?? '')}»: ожидается vX.Y.Z или vX.Y.Z-rc.N (например, v0.13.0).`,
    };
  }
  const normalizedTag = tag.trim();
  const version = normalizedTag.slice(1);
  const result = { ok: true, tag: normalizedTag, version };
  if (typeof pkgVersion === 'string' && pkgVersion.trim().length > 0) {
    const expected = pkgVersion.trim();
    result.packageVersion = expected;
    result.matchesPackageVersion = version === expected;
    if (!result.matchesPackageVersion) {
      result.warning = `Тег ${normalizedTag} не совпадает с version в package.json (${expected}).`;
    }
  }
  return result;
}

/**
 * Извлечь раздел версии `X.Y.Z` (из тега `vX.Y.Z`) из текста `CHANGELOG.md`.
 * Если точный заголовок версии не найден, вернуть чистый fallback-блок с диапазоном коммитов.
 */
export function extractReleaseNotes(changelogText, tag, options = {}) {
  const rawTag = String(tag ?? '').trim();
  const version = rawTag.startsWith('v') ? rawTag.slice(1) : rawTag;
  const displayTag = rawTag.startsWith('v') ? rawTag : (version ? `v${version}` : 'release');

  if (typeof changelogText === 'string' && version.length > 0) {
    const escaped = escapeRegExp(version);
    const headingRe = new RegExp(`^##\\s+(?:\\[v?${escaped}\\]|v?${escaped})(?=$|[\\s—–·:(])`);
    const lines = changelogText.replace(/\r\n/g, '\n').split('\n');
    const startIdx = lines.findIndex((line) => headingRe.test(line.trimEnd()));

    if (startIdx !== -1) {
      let endIdx = lines.length;
      for (let i = startIdx + 1; i < lines.length; i += 1) {
        if (/^##\s+/.test(lines[i])) {
          endIdx = i;
          break;
        }
      }
      const section = lines.slice(startIdx, endIdx).join('\n').trim();
      if (section.length > 0) {
        return section;
      }
    }
  }

  const commitRange = typeof options.commitRange === 'string' && options.commitRange.trim().length > 0
    ? options.commitRange.trim()
    : 'HEAD';
  const commits = Array.isArray(options.commits)
    ? options.commits.map((line) => String(line).trim()).filter(Boolean)
    : [];

  const out = [
    `## ${displayTag}`,
    '',
    `Отдельный раздел для версии \`${version || displayTag}\` в \`CHANGELOG.md\` не найден.`,
    '',
    `- **Диапазон коммитов:** \`${commitRange}\``,
  ];

  if (commits.length > 0) {
    out.push('', '### Коммиты в диапазоне', '');
    for (const commitLine of commits) {
      out.push(`- ${commitLine}`);
    }
  } else {
    out.push('- **Подробности:** см. `CHANGELOG.md` и записи `changes/*.md`.');
  }

  return out.join('\n');
}

function runGit(args) {
  return execFileSync('git', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function collectFallbackGitInfo(tag) {
  let prevTag = '';
  try {
    const tags = runGit(['-c', 'versionsort.suffix=-', 'tag', '--list', 'v*.*.*', '--sort=-v:refname'])
      .split('\n')
      .map((t) => t.trim())
      .filter((t) => SEMVER_TAG_RE.test(t) && t !== tag);
    prevTag = tags[0] ?? '';
  } catch {
    prevTag = '';
  }

  let targetRef = 'HEAD';
  try {
    runGit(['rev-parse', '--verify', '--quiet', `${tag}^{commit}`]);
    targetRef = tag;
  } catch {
    targetRef = 'HEAD';
  }

  let commitRange = targetRef;
  if (prevTag) {
    commitRange = `${prevTag}..${targetRef}`;
  } else {
    try {
      commitRange = runGit(['rev-parse', '--short', targetRef]) || targetRef;
    } catch {
      commitRange = targetRef;
    }
  }

  let commits = [];
  try {
    const logRange = prevTag ? `${prevTag}..${targetRef}` : targetRef;
    const raw = runGit(['log', '--no-merges', '-n', '30', '--pretty=format:%h %s', logRange]);
    commits = raw ? raw.split('\n').map((l) => l.trim()).filter(Boolean) : [];
  } catch {
    commits = [];
  }

  return { commitRange, commits };
}

function parseCliArgs(argv) {
  const args = {
    tag: process.env.CI_COMMIT_TAG ?? '',
    changelog: 'CHANGELOG.md',
    out: '',
    packageJson: 'package.json',
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--tag' && i + 1 < argv.length) {
      args.tag = argv[++i];
    } else if (arg.startsWith('--tag=')) {
      args.tag = arg.slice('--tag='.length);
    } else if (arg === '--changelog' && i + 1 < argv.length) {
      args.changelog = argv[++i];
    } else if (arg.startsWith('--changelog=')) {
      args.changelog = arg.slice('--changelog='.length);
    } else if (arg === '--out' && i + 1 < argv.length) {
      args.out = argv[++i];
    } else if (arg.startsWith('--out=')) {
      args.out = arg.slice('--out='.length);
    } else if (arg === '--package' && i + 1 < argv.length) {
      args.packageJson = argv[++i];
    } else if (arg.startsWith('--package=')) {
      args.packageJson = arg.slice('--package='.length);
    } else if (arg === '--help' || arg === '-h') {
      args.help = true;
    } else {
      throw new Error(`Неизвестный аргумент: ${arg}`);
    }
  }
  return args;
}

function readPackageVersion(packageJsonPath) {
  if (!packageJsonPath || !existsSync(packageJsonPath)) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(packageJsonPath, 'utf8'));
    return typeof parsed?.version === 'string' ? parsed.version : undefined;
  } catch {
    return undefined;
  }
}

function main() {
  let args;
  try {
    args = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`release-notes: ${err.message}`);
    process.exitCode = 2;
    return;
  }

  if (args.help) {
    console.log('Использование: node tools/release-notes.mjs --tag vX.Y.Z [--changelog CHANGELOG.md] [--out release-notes.md]');
    return;
  }

  const pkgVersion = readPackageVersion(args.packageJson);
  const validation = validateReleaseTag(args.tag, pkgVersion);
  if (!validation.ok) {
    console.error(`release-notes: ${validation.error}`);
    process.exitCode = 1;
    return;
  }
  if (validation.warning) {
    console.warn(`release-notes: предупреждение: ${validation.warning}`);
  }

  const changelogText = args.changelog && existsSync(args.changelog)
    ? readFileSync(args.changelog, 'utf8')
    : '';

  const fallbackInfo = collectFallbackGitInfo(validation.tag);
  const notes = `${extractReleaseNotes(changelogText, validation.tag, fallbackInfo)}\n`;

  if (args.out) {
    const dir = dirname(args.out);
    if (dir && dir !== '.') {
      mkdirSync(dir, { recursive: true });
    }
    writeFileSync(args.out, notes, 'utf8');
    console.log(`release-notes: записано в ${args.out} (${validation.tag})`);
  } else {
    process.stdout.write(notes);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
