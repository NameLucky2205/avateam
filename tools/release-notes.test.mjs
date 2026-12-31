import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { extractReleaseNotes, validateReleaseTag } from './release-notes.mjs';

const SCRIPT_PATH = resolve(import.meta.dirname, 'release-notes.mjs');

const SAMPLE_CHANGELOG = `# Журнал изменений AVATEAM

## Где остановились (11.12.2026)

Краткая сводка.

## 0.13.0 — кандидат в 1.0 · декабрь 2026

- Автоматические релизы по тегам \`vX.Y.Z\`.
- Пост-деплой E2E-дым.

### Детали

- Выделенный контейнер воркера.

## [0.12.0] - 2026-12-11

- Аудит безопасности и контур 152-ФЗ.

## 0.0.5 — первая версия по накоплению · ноябрь 2026

- Первый выпуск.
`;

test('validateReleaseTag: принимает корректный тег и отмечает совпадение с package.json', () => {
  const res = validateReleaseTag('v0.13.0', '0.13.0');
  assert.equal(res.ok, true);
  assert.equal(res.tag, 'v0.13.0');
  assert.equal(res.version, '0.13.0');
  assert.equal(res.matchesPackageVersion, true);
  assert.equal(res.warning, undefined);
});

test('validateReleaseTag: предупреждает при расхождении с package.json, но не валит проверку', () => {
  const res = validateReleaseTag('v0.13.0', '0.0.4');
  assert.equal(res.ok, true);
  assert.equal(res.version, '0.13.0');
  assert.equal(res.matchesPackageVersion, false);
  assert.match(res.warning ?? '', /0\.0\.4/);
});

test('validateReleaseTag: принимает корректные prerelease-теги (vX.Y.Z-rc.N)', () => {
  for (const tag of ['v1.1.2-rc.1', 'v1.1.2-rc', 'v0.13.0-beta.2']) {
    const res = validateReleaseTag(tag, tag.slice(1));
    assert.equal(res.ok, true, `expected valid for ${tag}`);
    assert.equal(res.tag, tag);
    assert.equal(res.version, tag.slice(1));
    assert.equal(res.matchesPackageVersion, true);
  }
});

test('validateReleaseTag: отклоняет неверные форматы тега', () => {
  for (const bad of ['', '0.13.0', 'v0.13', 'v0.13.0-', 'v0.13.0-rc..1', 'v0.13.0-rc.', 'v0.13.0-.rc', 'v1.1.2-rc.01', 'v0.13.0+build.1', 'v1.2.3.4', 'release-1', null, undefined]) {
    const res = validateReleaseTag(bad, '0.13.0');
    assert.equal(res.ok, false, `expected invalid for ${String(bad)}`);
    assert.ok(res.error);
  }
});

test('extractReleaseNotes: извлекает раздел prerelease-версии (v1.1.2-rc.1) без коллизий с префиксом', () => {
  const rcChangelog = `# Changelog\n\n## [1.1.2-rc.1] - 2026-12-31\n\n- RC 1 fixes\n\n## [1.1.2-rc] - 2026-12-31\n\n- RC base\n\n## [1.1.1] - 2026-12-31\n\n- Stable\n`;
  const notes = extractReleaseNotes(rcChangelog, 'v1.1.2-rc.1');
  assert.match(notes, /^## \[1\.1\.2-rc\.1\] - 2026-12-31/);
  assert.match(notes, /- RC 1 fixes/);
  assert.doesNotMatch(notes, /- RC base/);
  assert.doesNotMatch(notes, /- Stable/);

  const baseRc = extractReleaseNotes(rcChangelog, 'v1.1.2-rc');
  assert.match(baseRc, /^## \[1\.1\.2-rc\] - 2026-12-31/);
  assert.match(baseRc, /- RC base/);
  assert.doesNotMatch(baseRc, /- RC 1 fixes/);
});

test('extractReleaseNotes: извлекает раздел версии с подзаголовками и не захватывает следующий раздел', () => {
  const notes = extractReleaseNotes(SAMPLE_CHANGELOG, 'v0.13.0');
  assert.match(notes, /^## 0\.13\.0 — кандидат в 1\.0/);
  assert.match(notes, /Пост-деплой E2E-дым/);
  assert.match(notes, /### Детали/);
  assert.match(notes, /Выделенный контейнер воркера/);
  assert.doesNotMatch(notes, /0\.12\.0/);
  assert.doesNotMatch(notes, /Где остановились/);
});

test('extractReleaseNotes: поддерживает Keep a Changelog заголовок с квадратными скобками', () => {
  const notes = extractReleaseNotes(SAMPLE_CHANGELOG, 'v0.12.0');
  assert.match(notes, /^## \[0\.12\.0\] - 2026-12-11/);
  assert.match(notes, /152-ФЗ/);
  assert.doesNotMatch(notes, /0\.0\.5/);
});

test('extractReleaseNotes: не путает префикс версии с prerelease или другой версией', () => {
  const tricky = `## 0.13.0-rc1\n\n- RC\n\n## 0.13.01\n\n- Other\n`;
  const notes = extractReleaseNotes(tricky, 'v0.13.0', { commitRange: 'v0.12.0..v0.13.0' });
  assert.doesNotMatch(notes, /- RC/);
  assert.doesNotMatch(notes, /- Other/);
  assert.match(notes, /v0\.12\.0\.\.v0\.13\.0/);
});

test('extractReleaseNotes: формирует чистый fallback-блок с диапазоном коммитов, если раздела нет', () => {
  const notes = extractReleaseNotes(SAMPLE_CHANGELOG, 'v0.14.0', {
    commitRange: 'v0.13.0..v0.14.0',
    commits: ['abc1234 feat: добавить релизы', 'def5678 fix: поправить дым'],
  });
  assert.match(notes, /^## v0\.14\.0/);
  assert.match(notes, /v0\.13\.0\.\.v0\.14\.0/);
  assert.match(notes, /- abc1234 feat: добавить релизы/);
  assert.match(notes, /- def5678 fix: поправить дым/);
});

test('CLI: записывает файл release-notes.md и возвращает ошибку на неверный тег', () => {
  const dir = mkdtempSync(join(tmpdir(), 'avateam-release-notes-'));
  try {
    const changelogPath = join(dir, 'CHANGELOG.md');
    const pkgPath = join(dir, 'package.json');
    const outPath = join(dir, 'out', 'release-notes.md');
    writeFileSync(changelogPath, SAMPLE_CHANGELOG, 'utf8');
    writeFileSync(pkgPath, JSON.stringify({ version: '0.13.0' }), 'utf8');

    execFileSync(process.execPath, [
      SCRIPT_PATH,
      '--tag', 'v0.13.0',
      '--changelog', changelogPath,
      '--package', pkgPath,
      '--out', outPath,
    ], { encoding: 'utf8' });

    const written = readFileSync(outPath, 'utf8');
    assert.match(written, /## 0\.13\.0/);
    assert.match(written, /Пост-деплой E2E-дым/);

    assert.throws(() => {
      execFileSync(process.execPath, [
        SCRIPT_PATH,
        '--tag', 'invalid-tag',
        '--changelog', changelogPath,
      ], { encoding: 'utf8', stdio: 'pipe' });
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
