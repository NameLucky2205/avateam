#!/usr/bin/env node
// Safe, scope-aware AST codemod to wrap user-visible Russian UI strings in
// `apps/web/src` (.vue and .ts) with `t(...)` from `@/i18n`.
//
// Safety guarantees:
//   - Never wraps comments, imports, types, regexes, SQL, console/logger calls,
//     comparison operands (`===`, `!==`, `case`, `.includes()`, object keys).
//   - Never wraps top-level module `const` in standalone `.ts` files (logs them
//     for explicit function/getter localization so initLocale() & live switching stay clean).
//   - Never shadows local variables named `t` (picks `t`, `tr`, or `_t` automatically).
//   - Preserves HTML attribute quoting (`:attr="t('...')"`, escaping `"` as `\x22`).
//
// Usage:
//   node tools/i18n/wrap-web.mjs --dry-run [--filter apps/web/src/mail]
//   node tools/i18n/wrap-web.mjs --apply [--filter apps/web/src/mail]

import fs from 'node:fs';
import path from 'node:path';
import {
  CYRILLIC_RE,
  REPO_ROOT,
  TRANSLATABLE_ATTRS,
  VUE_NODE,
  hasIgnoreComment,
  isAlreadyTranslatedArg,
  isExcludedTsContext,
  isLogicComparisonLiteral,
  sfc,
  ts,
  walkSourceFiles,
} from './ast-utils.mjs';

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const filterIdx = args.indexOf('--filter');
const filterPrefix = filterIdx !== -1 ? args[filterIdx + 1] : null;
const reportTopLevelIdx = args.indexOf('--report-top-level');
const reportTopLevelPath = reportTopLevelIdx !== -1 ? args[reportTopLevelIdx + 1] : null;

const SKIP_PREFIXES = [
  'apps/web/src/i18n/',
  'apps/web/src/help/',
  'apps/web/src/holidays/',
  'apps/web/src/lib/format.ts',
];

function jsSingleQuote(str, insideDoubleQuotedAttr = false) {
  let out = str
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  if (insideDoubleQuotedAttr) {
    out = out.replace(/"/g, '\\x22');
  }
  return `'${out}'`;
}

/** Collect all identifier names declared or imported in TS code (to pick a shadow-free helper name). */
function collectDeclaredIdentifiers(code, filePath) {
  const sf = ts.createSourceFile(filePath, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const names = new Set();
  function visit(node) {
    if (
      (ts.isVariableDeclaration(node) ||
        ts.isParameter(node) ||
        ts.isFunctionDeclaration(node) ||
        ts.isClassDeclaration(node) ||
        ts.isImportClause(node) ||
        ts.isImportSpecifier(node) ||
        ts.isNamespaceImport(node) ||
        ts.isBindingElement(node)) &&
      node.name &&
      ts.isIdentifier(node.name)
    ) {
      names.add(node.name.text);
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);
  return names;
}

/** Check if `@/i18n` already imports `t` (possibly aliased) and return its local name. */
function existingI18nImportName(code, filePath) {
  const sf = ts.createSourceFile(filePath, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  let found = null;
  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt)) continue;
    const mod = stmt.moduleSpecifier;
    if (!ts.isStringLiteral(mod)) continue;
    if (!mod.text.endsWith('/i18n') && mod.text !== '@/i18n' && mod.text !== './i18n' && mod.text !== '../i18n' && mod.text !== '@avateam/shared') continue;
    const bindings = stmt.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const el of bindings.elements) {
      const orig = el.propertyName ? el.propertyName.text : el.name.text;
      if (orig === 't') {
        found = el.name.text;
        break;
      }
    }
  }
  return found;
}

/** Pick shadow-free helper identifier (`t`, `tr`, `_t`, or `_tr`). */
function pickHelperName(declared, existing) {
  if (existing) return { fnName: existing, needsImport: false };
  for (const candidate of ['t', 'tr', '_t', '_tr']) {
    if (!declared.has(candidate)) return { fnName: candidate, needsImport: true };
  }
  return { fnName: '__i18nT', needsImport: true };
}

/** True when node is nested inside a function/arrow/method/getter (safe for lazy execution). */
function isInsideFunction(node) {
  let cur = node.parent;
  while (cur) {
    if (
      ts.isFunctionDeclaration(cur) ||
      ts.isFunctionExpression(cur) ||
      ts.isArrowFunction(cur) ||
      ts.isMethodDeclaration(cur) ||
      ts.isGetAccessorDeclaration(cur) ||
      ts.isSetAccessorDeclaration(cur)
    ) {
      return true;
    }
    cur = cur.parent;
  }
  return false;
}

/** True when node is inside a tagged template expression (`sql`...``, etc.). */
function isTaggedTemplate(node) {
  return node.parent && ts.isTaggedTemplateExpression(node.parent) && node.parent.template === node;
}

/** True when template expression contains nested template literals or complex unwrappable expressions. */
function hasNestedTemplate(node) {
  let found = false;
  function walk(n) {
    if (ts.isTemplateExpression(n) || ts.isNoSubstitutionTemplateLiteral(n)) {
      found = true;
      return;
    }
    ts.forEachChild(n, walk);
  }
  for (const span of node.templateSpans) {
    walk(span.expression);
    if (found) return true;
  }
  return false;
}

/** True if node is inside a `defineProps` / `defineEmits` / `defineOptions` / `withDefaults` call's type or event name. */
function isVueMacroMeta(node) {
  let cur = node.parent;
  while (cur) {
    if (ts.isCallExpression(cur) && ts.isIdentifier(cur.expression)) {
      const name = cur.expression.text;
      if (name === 'defineEmits' || name === 'defineOptions' || name === 'defineModel') return true;
    }
    cur = cur.parent;
  }
  return false;
}

/** Compute non-overlapping replacements for TS code (either a script block, .ts file, or template expression). */
function planTsEdits(code, filePath, fnName, { allowTopLevel, insideDoubleQuotedAttr = false, topLevelLog = null }) {
  const sf = ts.createSourceFile(filePath, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const edits = [];

  function visit(node) {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      if (!CYRILLIC_RE.test(node.text)) return;
      if (
        isExcludedTsContext(node) ||
        isLogicComparisonLiteral(node) ||
        isAlreadyTranslatedArg(node) ||
        isVueMacroMeta(node) ||
        isTaggedTemplate(node) ||
        hasIgnoreComment(code, node.getStart(sf))
      ) {
        return;
      }
      if (!allowTopLevel && !isInsideFunction(node)) {
        if (topLevelLog) {
          const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
          topLevelLog.push({ file: filePath, line, text: node.text.slice(0, 80) });
        }
        return;
      }
      edits.push({
        start: node.getStart(sf),
        end: node.getEnd(),
        text: `${fnName}(${jsSingleQuote(node.text, insideDoubleQuotedAttr)})`,
      });
      return;
    }

    if (ts.isTemplateExpression(node)) {
      const hasCyr =
        CYRILLIC_RE.test(node.head.text) ||
        node.templateSpans.some((s) => CYRILLIC_RE.test(s.literal.text));
      if (!hasCyr) {
        ts.forEachChild(node, visit);
        return;
      }
      if (
        isExcludedTsContext(node) ||
        isAlreadyTranslatedArg(node) ||
        isVueMacroMeta(node) ||
        isTaggedTemplate(node) ||
        hasIgnoreComment(code, node.getStart(sf))
      ) {
        return;
      }
      if (!allowTopLevel && !isInsideFunction(node)) {
        if (topLevelLog) {
          const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
          topLevelLog.push({ file: filePath, line, text: node.getText(sf).slice(0, 80) });
        }
        return;
      }
      if (hasNestedTemplate(node)) {
        // Still visit inner spans? Safer: skip and let check-i18n report for clean manual wrap.
        return;
      }
      // Build parameterized t('... {p0} ...', { p0: expr })
      let templateStr = node.head.text;
      const params = [];
      for (let i = 0; i < node.templateSpans.length; i++) {
        const span = node.templateSpans[i];
        const exprText = code.slice(span.expression.getStart(sf), span.expression.getEnd());
        // If inner expression contains double quotes inside an HTML attr, skip to avoid breaking HTML
        if (insideDoubleQuotedAttr && exprText.includes('"')) return;
        const pName = `v${i}`;
        templateStr += `{${pName}}${span.literal.text}`;
        params.push(`${pName}: ${exprText}`);
      }
      edits.push({
        start: node.getStart(sf),
        end: node.getEnd(),
        text: `${fnName}(${jsSingleQuote(templateStr, insideDoubleQuotedAttr)}, { ${params.join(', ')} })`,
      });
      return;
    }

    ts.forEachChild(node, visit);
  }

  visit(sf);
  return edits;
}

function applyEdits(source, edits) {
  if (!edits.length) return source;
  const sorted = [...edits].sort((a, b) => b.start - a.start);
  let out = source;
  let lastStart = Infinity;
  for (const e of sorted) {
    if (e.end > lastStart) continue; // skip overlap
    out = out.slice(0, e.start) + e.text + out.slice(e.end);
    lastStart = e.start;
  }
  return out;
}

function buildImportStatement(fnName) {
  return fnName === 't' ? "import { t } from '@/i18n';\n" : `import { t as ${fnName} } from '@/i18n';\n`;
}

function insertImportIntoScript(scriptContent, fnName) {
  // Insert right after last top-level import statement (or at start of script)
  const sf = ts.createSourceFile('block.ts', scriptContent, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  let insertPos = 0;
  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt)) {
      insertPos = stmt.getEnd();
      if (scriptContent[insertPos] === '\r') insertPos++;
      if (scriptContent[insertPos] === '\n') insertPos++;
    } else {
      break;
    }
  }
  const prefix = scriptContent.slice(0, insertPos);
  const needsLeadingNewline = prefix.length > 0 && !prefix.endsWith('\n');
  return prefix + (needsLeadingNewline ? '\n' : '') + buildImportStatement(fnName) + scriptContent.slice(insertPos);
}

function processVueFile(absPath, relPath, topLevelLog) {
  const source = fs.readFileSync(absPath, 'utf8');
  if (!CYRILLIC_RE.test(source)) return { changed: false, edits: 0 };

  const { descriptor } = sfc.parse(source, { filename: relPath });

  // Skip Options-API-only files without <script setup> if they have a plain <script> (handle manually)
  if (descriptor.script && !descriptor.scriptSetup) {
    // Only wrap script functions if present, skip template if no scriptSetup
    return { changed: false, edits: 0, skippedOptionsApi: true };
  }

  const setupCode = descriptor.scriptSetup?.content ?? '';
  const declared = setupCode ? collectDeclaredIdentifiers(setupCode, relPath) : new Set();
  const existing = setupCode ? existingI18nImportName(setupCode, relPath) : null;
  const { fnName, needsImport } = pickHelperName(declared, existing);

  const fileEdits = [];
  let usedInTemplate = false;
  let usedInScript = false;

  // 1. Plan <template> edits (offsets are absolute in `source`)
  if (descriptor.template?.ast) {
    const skipTags = new Set(['style', 'script']);
    function walkTpl(node, parentTag = '') {
      if (!node) return;
      if (node.type === VUE_NODE.TEXT && CYRILLIC_RE.test(node.content) && !skipTags.has(parentTag)) {
        const start = node.loc.start.offset;
        const end = node.loc.end.offset;
        if (!hasIgnoreComment(source, start)) {
          const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(node.content);
          if (m && m[2] && CYRILLIC_RE.test(m[2])) {
            const lead = m[1];
            const core = m[2];
            const trail = m[3];
            fileEdits.push({
              start,
              end,
              text: `${lead}{{ ${fnName}(${jsSingleQuote(core)}) }}${trail}`,
            });
            usedInTemplate = true;
          }
        }
      } else if (node.type === VUE_NODE.INTERPOLATION && node.content?.content && CYRILLIC_RE.test(node.content.content)) {
        const expr = node.content.content;
        const expStart = node.content.loc.start.offset;
        const subEdits = planTsEdits(`(${expr})`, relPath, fnName, { allowTopLevel: true });
        if (subEdits.length) {
          for (const e of subEdits) {
            // subtract 1 for leading '('
            fileEdits.push({ start: expStart + e.start - 1, end: expStart + e.end - 1, text: e.text });
          }
          usedInTemplate = true;
        }
      } else if (node.type === VUE_NODE.ELEMENT) {
        for (const prop of node.props ?? []) {
          if (
            prop.type === VUE_NODE.ATTRIBUTE &&
            TRANSLATABLE_ATTRS.has(prop.name) &&
            prop.value?.content &&
            CYRILLIC_RE.test(prop.value.content)
          ) {
            const start = prop.loc.start.offset;
            const end = prop.loc.end.offset;
            if (!hasIgnoreComment(source, start)) {
              fileEdits.push({
                start,
                end,
                text: `:${prop.name}="${fnName}(${jsSingleQuote(prop.value.content, true)})"`,
              });
              usedInTemplate = true;
            }
          } else if (prop.type === VUE_NODE.DIRECTIVE && prop.exp?.content && CYRILLIC_RE.test(prop.exp.content)) {
            const expr = prop.exp.content;
            const expStart = prop.exp.loc.start.offset;
            const subEdits = planTsEdits(`(${expr})`, relPath, fnName, {
              allowTopLevel: true,
              insideDoubleQuotedAttr: true,
            });
            if (subEdits.length) {
              for (const e of subEdits) {
                fileEdits.push({ start: expStart + e.start - 1, end: expStart + e.end - 1, text: e.text });
              }
              usedInTemplate = true;
            }
          }
        }
        for (const child of node.children ?? []) walkTpl(child, node.tag);
      } else if (Array.isArray(node.children)) {
        for (const child of node.children) walkTpl(child, parentTag);
      }
    }
    walkTpl(descriptor.template.ast);
  }

  // 2. Plan <script setup> edits
  if (descriptor.scriptSetup) {
    const baseOffset = descriptor.scriptSetup.loc.start.offset;
    const subEdits = planTsEdits(setupCode, relPath, fnName, { allowTopLevel: true });
    if (subEdits.length) {
      for (const e of subEdits) {
        fileEdits.push({ start: baseOffset + e.start, end: baseOffset + e.end, text: e.text });
      }
      usedInScript = true;
    }
  }

  if (!fileEdits.length) return { changed: false, edits: 0 };

  let next = applyEdits(source, fileEdits);

  // 3. Inject import into <script setup> (or add <script setup lang="ts"> if file had none)
  if ((usedInTemplate || usedInScript) && needsImport) {
    const reparsed = sfc.parse(next, { filename: relPath }).descriptor;
    if (reparsed.scriptSetup) {
      const sStart = reparsed.scriptSetup.loc.start.offset;
      const sEnd = reparsed.scriptSetup.loc.end.offset;
      const updatedBlock = insertImportIntoScript(reparsed.scriptSetup.content, fnName);
      next = next.slice(0, sStart) + updatedBlock + next.slice(sEnd);
    } else {
      const header = `<script setup lang="ts">\n${buildImportStatement(fnName)}</script>\n\n`;
      next = header + next;
    }
  }

  if (apply) fs.writeFileSync(absPath, next, 'utf8');
  return { changed: true, edits: fileEdits.length };
}

function processTsFile(absPath, relPath, topLevelLog) {
  const source = fs.readFileSync(absPath, 'utf8');
  if (!CYRILLIC_RE.test(source)) return { changed: false, edits: 0 };

  const declared = collectDeclaredIdentifiers(source, relPath);
  const existing = existingI18nImportName(source, relPath);
  const { fnName, needsImport } = pickHelperName(declared, existing);

  const edits = planTsEdits(source, relPath, fnName, {
    allowTopLevel: false,
    topLevelLog,
  });
  if (!edits.length) return { changed: false, edits: 0 };

  let next = applyEdits(source, edits);
  if (needsImport) next = insertImportIntoScript(next, fnName);
  if (apply) fs.writeFileSync(absPath, next, 'utf8');
  return { changed: true, edits: edits.length };
}

const files = walkSourceFiles('apps/web/src', ['.vue', '.ts']);
const topLevelLog = [];
let filesChanged = 0;
let totalEdits = 0;
const skippedOptionsApi = [];

for (const abs of files) {
  const rel = path.relative(REPO_ROOT, abs);
  if (SKIP_PREFIXES.some((p) => rel.startsWith(p))) continue;
  if (filterPrefix && !rel.startsWith(filterPrefix)) continue;

  const res = abs.endsWith('.vue')
    ? processVueFile(abs, rel, topLevelLog)
    : processTsFile(abs, rel, topLevelLog);
  if (res.skippedOptionsApi) skippedOptionsApi.push(rel);
  if (res.changed) {
    filesChanged++;
    totalEdits += res.edits;
  }
}

if (reportTopLevelPath) {
  fs.mkdirSync(path.dirname(path.resolve(reportTopLevelPath)), { recursive: true });
  fs.writeFileSync(reportTopLevelPath, JSON.stringify(topLevelLog, null, 2), 'utf8');
}

console.log(
  `wrap-web (${apply ? 'APPLY' : 'DRY-RUN'}) | filesChanged=${filesChanged} | totalEdits=${totalEdits} | skippedOptionsApi=${skippedOptionsApi.length} | topLevelTsLiterals=${topLevelLog.length}`,
);
if (skippedOptionsApi.length) {
  console.log('Options-API files skipped for manual review:', skippedOptionsApi);
}
