#!/usr/bin/env node
// Deterministic CI gate for AVATEAM bilingual EN + RU i18n coverage & integrity.
//
// Usage:
//   node tools/i18n/check-i18n.mjs [--strict-unwrapped] [--dump-missing <path.json>]
//
// Checks:
//   1. No conflicting duplicate keys across EN catalog shards.
//   2. No stray Cyrillic characters in EN catalog values (except intentional autonym 'Русский').
//   3. Exact `{placeholder}` parity between RU keys and EN values.
//   4. 100% of extracted `t()`/`tc()`/`i18n()`/Zod/API-error keys exist in EN catalog.
//   5. All `help/*.md` articles have matching `help/en/*.md` with 0 Cyrillic characters.
//   6. (With --strict-unwrapped) Zero unwrapped user-visible Cyrillic strings in Web UI.

import fs from 'node:fs';
import path from 'node:path';
import {
  CYRILLIC_RE,
  REPO_ROOT,
  TRANSLATABLE_ATTRS,
  VUE_NODE,
  extractKeysFromTs,
  extractKeysFromVue,
  extractPlaceholders,
  hasIgnoreComment,
  isAlreadyTranslatedArg,
  isExcludedTsContext,
  isLogicComparisonLiteral,
  loadEnCatalogFromShards,
  sfc,
  ts,
  walkSourceFiles,
} from './ast-utils.mjs';

const args = process.argv.slice(2);
const strictUnwrapped = args.includes('--strict-unwrapped');
const dumpIdx = args.indexOf('--dump-missing');
const dumpPath = dumpIdx !== -1 ? args[dumpIdx + 1] : null;

const ALLOWED_CYRILLIC_VALUES = new Set(['Русский']);

// Files explicitly dealing with Russian legal/holiday/translit rules (not EN UI)
const UNWRAPPED_ALLOWLIST = [
  'apps/web/src/holidays/',
  'apps/web/src/help/help-i18n.ts',
  'apps/web/src/help/help-parser.ts',
  'apps/web/src/help/demos/',
  'apps/web/src/lib/format.ts',
];

function isAllowlistedForUnwrapped(relPath) {
  return UNWRAPPED_ALLOWLIST.some((prefix) => relPath.startsWith(prefix));
}

function collectUnwrappedInTs(code, relPath) {
  const sf = ts.createSourceFile(relPath, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const issues = [];
  function visit(node) {
    if (
      (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
      CYRILLIC_RE.test(node.text)
    ) {
      if (
        !isExcludedTsContext(node) &&
        !isLogicComparisonLiteral(node) &&
        !isAlreadyTranslatedArg(node) &&
        !hasIgnoreComment(code, node.getStart(sf))
      ) {
        const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
        issues.push({ file: relPath, line, text: node.text.slice(0, 80) });
      }
    } else if (ts.isTemplateExpression(node)) {
      const hasCyr =
        CYRILLIC_RE.test(node.head.text) ||
        node.templateSpans.some((s) => CYRILLIC_RE.test(s.literal.text));
      if (
        hasCyr &&
        !isExcludedTsContext(node) &&
        !isAlreadyTranslatedArg(node) &&
        !hasIgnoreComment(code, node.getStart(sf))
      ) {
        const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
        issues.push({ file: relPath, line, text: node.getText(sf).slice(0, 80) });
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);
  return issues;
}

function collectUnwrappedInVue(code, relPath) {
  const { descriptor } = sfc.parse(code, { filename: relPath });
  const issues = [];
  if (descriptor.template?.ast) {
    function walkTpl(node) {
      if (!node) return;
      if (node.type === VUE_NODE.TEXT && CYRILLIC_RE.test(node.content)) {
        const offset = node.loc?.start?.offset ?? 0;
        if (!hasIgnoreComment(code, offset)) {
          issues.push({ file: relPath, line: node.loc?.start?.line ?? 0, text: node.content.trim().slice(0, 80) });
        }
      } else if (node.type === VUE_NODE.ELEMENT) {
        for (const prop of node.props ?? []) {
          if (
            prop.type === VUE_NODE.ATTRIBUTE &&
            TRANSLATABLE_ATTRS.has(prop.name) &&
            prop.value?.content &&
            CYRILLIC_RE.test(prop.value.content)
          ) {
            const offset = prop.loc?.start?.offset ?? 0;
            if (!hasIgnoreComment(code, offset)) {
              issues.push({
                file: relPath,
                line: prop.loc?.start?.line ?? 0,
                text: `${prop.name}="${prop.value.content.slice(0, 60)}"`,
              });
            }
          } else if (prop.type === VUE_NODE.DIRECTIVE && prop.exp?.content && CYRILLIC_RE.test(prop.exp.content)) {
            const sub = collectUnwrappedInTs(`(${prop.exp.content});`, relPath);
            for (const s of sub) issues.push({ file: relPath, line: prop.loc?.start?.line ?? 0, text: s.text });
          }
        }
        for (const child of node.children ?? []) walkTpl(child);
      } else if (node.type === VUE_NODE.INTERPOLATION && node.content?.content && CYRILLIC_RE.test(node.content.content)) {
        const sub = collectUnwrappedInTs(`(${node.content.content});`, relPath);
        for (const s of sub) issues.push({ file: relPath, line: node.loc?.start?.line ?? 0, text: s.text });
      } else if (Array.isArray(node.children)) {
        for (const child of node.children) walkTpl(child);
      }
    }
    walkTpl(descriptor.template.ast);
  }
  if (descriptor.script?.content) {
    issues.push(...collectUnwrappedInTs(descriptor.script.content, relPath));
  }
  if (descriptor.scriptSetup?.content) {
    issues.push(...collectUnwrappedInTs(descriptor.scriptSetup.content, relPath));
  }
  return issues;
}

// 1. Load EN catalog & verify barrel imports every shard
const { entries: enCatalog, duplicates, shards } = loadEnCatalogFromShards();
let errorCount = 0;

const enBarrelText = fs.readFileSync(path.join(REPO_ROOT, 'packages/shared/src/i18n/en.ts'), 'utf8');
for (const shardFile of shards) {
  const importPath = `./locales/en/${shardFile.replace(/\.ts$/, '.js')}`;
  if (!enBarrelText.includes(importPath)) {
    console.error(`FAIL: EN shard ${shardFile} is not imported in packages/shared/src/i18n/en.ts`);
    errorCount++;
  }
}

if (duplicates.length > 0) {
  console.error(`FAIL: ${duplicates.length} conflicting duplicate keys across EN shards:`);
  for (const d of duplicates.slice(0, 20)) {
    console.error(`  - "${d.key}": [${d.first.shard}] "${d.first.value}" vs [${d.second.shard}] "${d.second.value}"`);
  }
  errorCount += duplicates.length;
}

// 2. Check EN catalog values for stray Cyrillic & placeholder parity
const cyrillicValues = [];
const placeholderMismatches = [];
for (const [key, { value, shard }] of enCatalog) {
  if (!value.trim()) {
    console.error(`FAIL: Empty EN value in ${shard} for key "${key}"`);
    errorCount++;
  }
  if (CYRILLIC_RE.test(value) && !ALLOWED_CYRILLIC_VALUES.has(value)) {
    cyrillicValues.push({ key, value, shard });
  }
  const srcPh = extractPlaceholders(key);
  const enPh = extractPlaceholders(value);
  if (srcPh.join(',') !== enPh.join(',')) {
    placeholderMismatches.push({ key, value, shard, srcPh, enPh });
  }
}

if (cyrillicValues.length > 0) {
  console.error(`FAIL: ${cyrillicValues.length} EN catalog values still contain Cyrillic:`);
  for (const c of cyrillicValues.slice(0, 20)) {
    console.error(`  - [${c.shard}] "${c.key}" -> "${c.value}"`);
  }
  errorCount += cyrillicValues.length;
}

if (placeholderMismatches.length > 0) {
  console.error(`FAIL: ${placeholderMismatches.length} placeholder mismatches between RU key and EN value:`);
  for (const m of placeholderMismatches.slice(0, 20)) {
    console.error(`  - [${m.shard}] "${m.key}" [${m.srcPh}] -> "${m.value}" [${m.enPh}]`);
  }
  errorCount += placeholderMismatches.length;
}

// 3. Extract keys from Web, Shared, API
const extracted = new Map(); // key -> Set<relPath>
const addExtracted = (items) => {
  for (const item of items) {
    const rel = path.relative(REPO_ROOT, item.file);
    if (!extracted.has(item.key)) extracted.set(item.key, new Set());
    extracted.get(item.key).add(rel);
  }
};

const webFiles = walkSourceFiles('apps/web/src', ['.vue', '.ts']);
for (const f of webFiles) {
  const code = fs.readFileSync(f, 'utf8');
  if (!CYRILLIC_RE.test(code)) continue;
  addExtracted(f.endsWith('.vue') ? extractKeysFromVue(code, f) : extractKeysFromTs(code, f));
}

const sharedFiles = walkSourceFiles('packages/shared/src', ['.ts']);
for (const f of sharedFiles) {
  const code = fs.readFileSync(f, 'utf8');
  if (!CYRILLIC_RE.test(code)) continue;
  addExtracted(extractKeysFromTs(code, f, { includeZodAndErrors: true }));
}

const apiFiles = walkSourceFiles('apps/api/src', ['.ts']);
for (const f of apiFiles) {
  const code = fs.readFileSync(f, 'utf8');
  if (!CYRILLIC_RE.test(code)) continue;
  addExtracted(extractKeysFromTs(code, f, { includeZodAndErrors: true }));
}

const missingKeys = [];
for (const [key, files] of extracted) {
  if (!enCatalog.has(key)) {
    missingKeys.push({ key, files: [...files].sort() });
  }
}

if (dumpPath) {
  fs.mkdirSync(path.dirname(path.resolve(dumpPath)), { recursive: true });
  fs.writeFileSync(dumpPath, JSON.stringify(missingKeys, null, 2), 'utf8');
  console.log(`Dumped ${missingKeys.length} missing keys to ${dumpPath}`);
}

if (missingKeys.length > 0) {
  console.error(`FAIL: ${missingKeys.length} extracted i18n keys are missing from EN catalog:`);
  for (const m of missingKeys.slice(0, 25)) {
    console.error(`  - "${m.key}" (${m.files[0]})`);
  }
  errorCount += missingKeys.length;
}

// 4. Help articles parity
const helpDir = path.join(REPO_ROOT, 'help');
const helpEnDir = path.join(REPO_ROOT, 'help/en');
const ruHelpFiles = fs
  .readdirSync(helpDir)
  .filter((f) => f.endsWith('.md') && f !== 'README.md')
  .sort();
for (const f of ruHelpFiles) {
  const enPath = path.join(helpEnDir, f);
  if (!fs.existsSync(enPath)) {
    console.error(`FAIL: Missing English help article help/en/${f}`);
    errorCount++;
    continue;
  }
  const txt = fs.readFileSync(enPath, 'utf8');
  if (CYRILLIC_RE.test(txt)) {
    console.error(`FAIL: Cyrillic found in help/en/${f}`);
    errorCount++;
  }
}

// 5. Optional strict unwrapped Cyrillic check on Web UI
let unwrappedCount = 0;
if (strictUnwrapped) {
  const unwrapped = [];
  for (const f of webFiles) {
    const rel = path.relative(REPO_ROOT, f);
    if (isAllowlistedForUnwrapped(rel)) continue;
    const code = fs.readFileSync(f, 'utf8');
    if (!CYRILLIC_RE.test(code)) continue;
    unwrapped.push(...(f.endsWith('.vue') ? collectUnwrappedInVue(code, rel) : collectUnwrappedInTs(code, rel)));
  }
  unwrappedCount = unwrapped.length;
  if (unwrappedCount > 0) {
    console.error(`FAIL: ${unwrappedCount} unwrapped user-visible Cyrillic strings in apps/web/src:`);
    for (const u of unwrapped.slice(0, 30)) {
      console.error(`  - ${u.file}:${u.line} -> ${u.text}`);
    }
    errorCount += unwrappedCount;
  }
}

console.log(
  `i18n:check summary | shards=${shards.length} | catalog=${enCatalog.size} | extracted=${extracted.size} | missing=${missingKeys.length} | help=${ruHelpFiles.length} | unwrapped=${unwrappedCount}`,
);

process.exit(errorCount > 0 ? 1 : 0);
