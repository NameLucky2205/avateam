// Сборка production JS для @avateam/api без зависимости от tsx в рантайме.
//
// 1. Компилирует apps/api/src -> apps/api/dist через tsc (сохраняет структуру
//    каталогов 1-в-1, чтобы все относительные пути через import.meta.url —
//    package.json, build-info.json, changes/, templates/, mail-brands/ —
//    оставались на той же глубине).
// 2. Компилирует packages/shared/src -> apps/api/dist/_shared и переписывает
//    импорты '@avateam/shared' внутри dist/**/*.js на относительные пути к
//    dist/_shared/*.js: это позволяет запускать `node dist/server.js` и
//    `node dist/worker-entry.js` на чистом Node 22 ESM без tsx, не ломая
//    существующие TS-экспорты packages/shared для Vite/Vitest/tsx.
// 3. Копирует не-TS рантайм-ресурсы (CA-сертификаты .pem).
import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const apiDir = fileURLToPath(new URL('..', import.meta.url));
const repoDir = fileURLToPath(new URL('../../..', import.meta.url));
const distDir = join(apiDir, 'dist');
const sharedOutDir = join(distDir, '_shared');
const eeSrcEntry = join(apiDir, 'ee', 'index.ts');
const eeDistDir = join(distDir, 'ee');
const eeTmpDir = join(apiDir, 'dist-ee-tmp');
const requestedEdition = (process.env.AVATEAM_EDITION ?? '').trim().toLowerCase();
const buildEnterprise = requestedEdition !== 'community' && existsSync(eeSrcEntry);
const tscBin = join(apiDir, 'node_modules', '.bin', process.platform === 'win32' ? 'tsc.cmd' : 'tsc');

function runTsc(args, cwd) {
  execFileSync(tscBin, args, { cwd, stdio: 'inherit' });
}

function walkJsFiles(dir, skipDir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (full === skipDir) continue;
    if (entry.isDirectory()) {
      walkJsFiles(full, skipDir, out);
    } else if (entry.name.endsWith('.js')) {
      out.push(full);
    }
  }
  return out;
}

function rewriteSpecifiers(filePath, rewriteSrcRelative) {
  const src = readFileSync(filePath, 'utf8');
  let next = src;

  if (next.includes('@avateam/shared')) {
    const fileDir = dirname(filePath);
    const relToShared = relative(fileDir, sharedOutDir).split('\\').join('/');
    const prefix = relToShared.startsWith('.') ? relToShared : `./${relToShared}`;

    const resolveTarget = (subpath) => {
      const target = subpath ? `${subpath}.js` : 'index.js';
      const joined = posix.join(prefix, target);
      return joined.startsWith('.') ? joined : `./${joined}`;
    };

    // Переписываем только строковые спецификаторы в static/dynamic import и export ... from.
    next = next.replace(
      /(\b(?:from|import)\s*\(?\s*['"])@avateam\/shared(?:\/([^'"]+))?(['"])/g,
      (_full, open, subpath, close) => `${open}${resolveTarget(subpath)}${close}`,
    );
  }

  if (rewriteSrcRelative) {
    // В dist/ee/* пути ../src/* соответствуют ../ (так как apps/api/src скомпилирован прямо в dist/).
    next = next.replace(
      /(\b(?:from|import)\s*\(?\s*['"](?:\.\.\/)+)src\/([^'"]+['"])/g,
      '$1$2',
    );
  }

  if (next === src) return false;
  writeFileSync(filePath, next, 'utf8');
  return true;
}

rmSync(distDir, { recursive: true, force: true });
rmSync(eeTmpDir, { recursive: true, force: true });

runTsc(['-p', 'tsconfig.build.json'], apiDir);
if (buildEnterprise) {
  runTsc(['-p', 'tsconfig.ee.json'], apiDir);
  cpSync(join(eeTmpDir, 'ee'), eeDistDir, { recursive: true });
  rmSync(eeTmpDir, { recursive: true, force: true });
}
runTsc(
  [
    '-p',
    join(repoDir, 'packages', 'shared', 'tsconfig.build.json'),
    '--outDir',
    sharedOutDir,
    '--declaration',
    'false',
  ],
  join(repoDir, 'packages', 'shared'),
);

const certsSrc = join(apiDir, 'src', 'channels', 'bots', 'certs');
const certsDst = join(distDir, 'channels', 'bots', 'certs');
mkdirSync(certsDst, { recursive: true });
copyFileSync(
  join(certsSrc, 'russian-trusted-root-ca.pem'),
  join(certsDst, 'russian-trusted-root-ca.pem'),
);

let rewritten = 0;
for (const file of walkJsFiles(distDir, sharedOutDir)) {
  const isEe = file.startsWith(`${eeDistDir}/`) || file.startsWith(`${eeDistDir}\\`);
  if (rewriteSpecifiers(file, isEe)) rewritten += 1;
}

const requiredOutputs = [
  join(distDir, 'server.js'),
  join(distDir, 'worker-entry.js'),
  join(sharedOutDir, 'index.js'),
  join(certsDst, 'russian-trusted-root-ca.pem'),
  ...(buildEnterprise ? [join(eeDistDir, 'index.js')] : []),
];
for (const p of requiredOutputs) {
  if (!existsSync(p)) {
    throw new Error(`API build incomplete: missing ${p}`);
  }
}

console.log(`[api-build] OK (${buildEnterprise ? 'enterprise' : 'community'}): compiled apps/api/dist (rewrote imports in ${rewritten} files)`);
