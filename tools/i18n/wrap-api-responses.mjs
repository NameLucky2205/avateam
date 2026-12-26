#!/usr/bin/env node
// Scope-aware AST codemod to wrap user-facing API HTTP error responses and
// dynamic error template literals in `apps/api/src` with `t(...)` from `@avateam/shared`.
//
// Targets:
//   1. Direct `res.status(...).json({ error: '...' | `...` })` / `res.json({ error: ... })`
//      (including ternary and `??` / `||` fallback literals) — Express's final error
//      handler only catches *thrown* errors, not direct `res.json({ error })` calls.
//   2. Dynamic template-literal error messages in `new Error(`...`)`,
//      `new InvalidToolArgs(`...`)`, and `httpError` / `badRequest` / `forbidden` /
//      `notFound` / `FORBIDDEN` calls (static `new Error('...')` is already translated
//      by server.ts's error handler safety net).
//
// Safety guarantees:
//   - Never wraps comments, imports, types, regexes, SQL, console/logger calls, tests,
//     or top-level module `const` declarations.
//   - Never shadows local identifiers named `t` (picks `t`, `tr`, `_t`, or `_tr`).
//   - Reuses or merges into an existing value `import { ... } from '@avateam/shared'`.
//   - Never touches MCP tool `description` properties (keeps `pnpm mcp:docs:check` green).
//
// Usage:
//   node tools/i18n/wrap-api-responses.mjs --dry-run [--filter apps/api/src/routes]
//   node tools/i18n/wrap-api-responses.mjs --apply [--filter apps/api/src/routes]

import fs from 'node:fs';
import path from 'node:path';
import {
  CYRILLIC_RE,
  REPO_ROOT,
  hasIgnoreComment,
  isAlreadyTranslatedArg,
  isExcludedTsContext,
  ts,
  walkSourceFiles,
} from './ast-utils.mjs';

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const filterIdx = args.indexOf('--filter');
const filterPrefix = filterIdx !== -1 ? args[filterIdx + 1] : null;
const verbose = args.includes('--verbose');

const ERROR_HELPER_NAMES = new Set([
  'httpError',
  'badRequest',
  'forbidden',
  'notFound',
  'FORBIDDEN',
]);

function jsSingleQuote(str) {
  const out = str
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  return `'${out}'`;
}

/** Collect all identifier names declared or imported in TS code (to avoid shadowing `t`). */
function collectDeclaredIdentifiers(sf) {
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

/** Find existing `t` import from `@avateam/shared`, or a value import statement we can extend. */
function inspectSharedImport(sf) {
  let existingLocalName = null;
  let valueImportDecl = null;
  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    if (stmt.moduleSpecifier.text !== '@avateam/shared') continue;
    const clause = stmt.importClause;
    if (!clause || clause.isTypeOnly) continue;
    const bindings = clause.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    if (!valueImportDecl) valueImportDecl = stmt;
    for (const el of bindings.elements) {
      if (el.isTypeOnly) continue;
      const orig = el.propertyName ? el.propertyName.text : el.name.text;
      if (orig === 't') {
        existingLocalName = el.name.text;
        break;
      }
    }
    if (existingLocalName) break;
  }
  return { existingLocalName, valueImportDecl };
}

function pickHelperName(declared, existingLocalName) {
  if (existingLocalName) return { fnName: existingLocalName, needsImport: false };
  for (const candidate of ['t', 'tr', '_t', '_tr']) {
    if (!declared.has(candidate)) return { fnName: candidate, needsImport: true };
  }
  return { fnName: '__i18nT', needsImport: true };
}

function isInsideFunction(node) {
  let cur = node.parent;
  while (cur) {
    if (
      ts.isFunctionDeclaration(cur) ||
      ts.isFunctionExpression(cur) ||
      ts.isArrowFunction(cur) ||
      ts.isMethodDeclaration(cur) ||
      ts.isGetAccessorDeclaration(cur) ||
      ts.isSetAccessorDeclaration(cur) ||
      ts.isConstructorDeclaration(cur)
    ) {
      return true;
    }
    cur = cur.parent;
  }
  return false;
}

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

function templateHasCyrillic(node) {
  return (
    CYRILLIC_RE.test(node.head.text) ||
    node.templateSpans.some((s) => CYRILLIC_RE.test(s.literal.text))
  );
}

function templateHasLiteralBraces(node) {
  if (/[{}]/.test(node.head.text)) return true;
  return node.templateSpans.some((s) => /[{}]/.test(s.literal.text));
}

function formatTemplateCall(node, code, sf, fnName) {
  let templateStr = node.head.text;
  const params = [];
  for (let i = 0; i < node.templateSpans.length; i += 1) {
    const span = node.templateSpans[i];
    const exprText = code.slice(span.expression.getStart(sf), span.expression.getEnd());
    const pName = `v${i}`;
    templateStr += `{${pName}}${span.literal.text}`;
    params.push(`${pName}: ${exprText}`);
  }
  return `${fnName}(${jsSingleQuote(templateStr)}, { ${params.join(', ')} })`;
}

function planFileEdits(code, filePath) {
  const sf = ts.createSourceFile(filePath, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const declared = collectDeclaredIdentifiers(sf);
  const { existingLocalName, valueImportDecl } = inspectSharedImport(sf);
  const { fnName, needsImport } = pickHelperName(declared, existingLocalName);

  const edits = [];
  const counts = { jsonLiteral: 0, jsonTemplate: 0, newErrorTemplate: 0, helperTemplate: 0, skipped: 0 };

  function tryWrapExpr(expr, bucket) {
    if (!expr) return;
    if (ts.isParenthesizedExpression(expr)) {
      tryWrapExpr(expr.expression, bucket);
      return;
    }
    if (ts.isConditionalExpression(expr)) {
      tryWrapExpr(expr.whenTrue, bucket);
      tryWrapExpr(expr.whenFalse, bucket);
      return;
    }
    if (
      ts.isBinaryExpression(expr) &&
      (expr.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ||
        expr.operatorToken.kind === ts.SyntaxKind.BarBarToken)
    ) {
      tryWrapExpr(expr.left, bucket);
      tryWrapExpr(expr.right, bucket);
      return;
    }
    if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
      if (!CYRILLIC_RE.test(expr.text)) return;
      if (isExcludedTsContext(expr) || isAlreadyTranslatedArg(expr) || hasIgnoreComment(code, expr.getStart(sf))) return;
      if (!isInsideFunction(expr)) {
        counts.skipped += 1;
        return;
      }
      edits.push({
        start: expr.getStart(sf),
        end: expr.getEnd(),
        text: `${fnName}(${jsSingleQuote(expr.text)})`,
      });
      counts[bucket] += 1;
      return;
    }
    if (ts.isTemplateExpression(expr)) {
      if (!templateHasCyrillic(expr)) return;
      if (isExcludedTsContext(expr) || isAlreadyTranslatedArg(expr) || hasIgnoreComment(code, expr.getStart(sf))) return;
      if (!isInsideFunction(expr) || hasNestedTemplate(expr) || templateHasLiteralBraces(expr)) {
        counts.skipped += 1;
        return;
      }
      edits.push({
        start: expr.getStart(sf),
        end: expr.getEnd(),
        text: formatTemplateCall(expr, code, sf, fnName),
      });
      counts[bucket === 'jsonLiteral' ? 'jsonTemplate' : bucket] += 1;
    }
  }

  function tryWrapTemplateOnly(expr, bucket) {
    if (!expr || !ts.isTemplateExpression(expr)) return;
    if (!templateHasCyrillic(expr)) return;
    if (isExcludedTsContext(expr) || isAlreadyTranslatedArg(expr) || hasIgnoreComment(code, expr.getStart(sf))) return;
    if (!isInsideFunction(expr) || hasNestedTemplate(expr) || templateHasLiteralBraces(expr)) {
      counts.skipped += 1;
      return;
    }
    edits.push({
      start: expr.getStart(sf),
      end: expr.getEnd(),
      text: formatTemplateCall(expr, code, sf, fnName),
    });
    counts[bucket] += 1;
  }

  function visit(node) {
    if (ts.isCallExpression(node)) {
      const callee = ts.isIdentifier(node.expression)
        ? node.expression.text
        : ts.isPropertyAccessExpression(node.expression)
          ? node.expression.name.text
          : '';

      // 1. Direct res.status(...).json({ error: ... }) / res.json({ error: ... })
      if (callee === 'json' && node.arguments[0] && ts.isObjectLiteralExpression(node.arguments[0])) {
        for (const prop of node.arguments[0].properties) {
          if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name) && prop.name.text === 'error') {
            tryWrapExpr(prop.initializer, 'jsonLiteral');
          }
        }
      }

      // 2. Dynamic template-literal messages in httpError / badRequest / forbidden / notFound / FORBIDDEN
      if (ERROR_HELPER_NAMES.has(callee)) {
        for (const arg of node.arguments) {
          tryWrapTemplateOnly(arg, 'helperTemplate');
        }
      }
    } else if (ts.isNewExpression(node) && ts.isIdentifier(node.expression)) {
      const name = node.expression.text;
      if (name === 'Error' && node.arguments?.[0]) {
        tryWrapTemplateOnly(node.arguments[0], 'newErrorTemplate');
      } else if (name === 'InvalidToolArgs' && node.arguments?.[0]) {
        tryWrapTemplateOnly(node.arguments[0], 'helperTemplate');
        const arg1 = node.arguments?.[1];
        if (arg1 && ts.isObjectLiteralExpression(arg1)) {
          for (const prop of arg1.properties) {
            if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name) && prop.name.text === 'hint') {
              tryWrapTemplateOnly(prop.initializer, 'helperTemplate');
            }
          }
        }
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sf);
  return { sf, edits, counts, fnName, needsImport, valueImportDecl };
}

function applyEdits(source, edits) {
  if (!edits.length) return source;
  const sorted = [...edits].sort((a, b) => b.start - a.start);
  let out = source;
  let lastStart = Infinity;
  for (const e of sorted) {
    if (e.end > lastStart) continue;
    out = out.slice(0, e.start) + e.text + out.slice(e.end);
    lastStart = e.start;
  }
  return out;
}

function addSharedImport(code, filePath, fnName) {
  const sf = ts.createSourceFile(filePath, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const { existingLocalName, valueImportDecl } = inspectSharedImport(sf);
  if (existingLocalName) return code;

  const specifier = fnName === 't' ? 't' : `t as ${fnName}`;

  if (valueImportDecl) {
    const bindings = valueImportDecl.importClause.namedBindings;
    const closeBracePos = bindings.getEnd() - 1;
    const inner = code.slice(bindings.getStart(sf) + 1, closeBracePos);
    const trimmed = inner.trimEnd();
    const hasTrailingComma = trimmed.endsWith(',');
    const isMultiline = inner.includes('\n');
    if (isMultiline) {
      const indentMatch = /\n([ \t]+)\S/.exec(inner);
      const indent = indentMatch ? indentMatch[1] : '  ';
      const insertAt = bindings.getStart(sf) + 1 + trimmed.length;
      const piece = hasTrailingComma ? `\n${indent}${specifier},` : `,\n${indent}${specifier},`;
      return code.slice(0, insertAt) + piece + code.slice(insertAt);
    }
    const insertAt = bindings.getStart(sf) + 1 + trimmed.length;
    const piece = hasTrailingComma ? ` ${specifier}` : `, ${specifier}`;
    return code.slice(0, insertAt) + piece + code.slice(insertAt);
  }

  // Insert a new import right after the last top-level import statement
  let insertPos = 0;
  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt)) {
      insertPos = stmt.getEnd();
      if (code[insertPos] === '\r') insertPos += 1;
      if (code[insertPos] === '\n') insertPos += 1;
    } else {
      break;
    }
  }
  const prefix = code.slice(0, insertPos);
  const needsLeadingNewline = prefix.length > 0 && !prefix.endsWith('\n');
  return `${prefix}${needsLeadingNewline ? '\n' : ''}import { ${specifier} } from '@avateam/shared';\n${code.slice(insertPos)}`;
}

const files = walkSourceFiles('apps/api/src', ['.ts']);
let filesChanged = 0;
const totals = { jsonLiteral: 0, jsonTemplate: 0, newErrorTemplate: 0, helperTemplate: 0, skipped: 0 };

for (const abs of files) {
  const rel = path.relative(REPO_ROOT, abs);
  if (filterPrefix && !rel.startsWith(filterPrefix)) continue;
  const source = fs.readFileSync(abs, 'utf8');
  if (!CYRILLIC_RE.test(source)) continue;

  const { edits, counts, fnName, needsImport } = planFileEdits(source, rel);
  totals.jsonLiteral += counts.jsonLiteral;
  totals.jsonTemplate += counts.jsonTemplate;
  totals.newErrorTemplate += counts.newErrorTemplate;
  totals.helperTemplate += counts.helperTemplate;
  totals.skipped += counts.skipped;

  if (!edits.length) continue;
  filesChanged += 1;
  if (verbose) {
    console.log(`  ${rel} (fn=${fnName}):`, counts);
  }
  if (apply) {
    let next = applyEdits(source, edits);
    if (needsImport) next = addSharedImport(next, rel, fnName);
    fs.writeFileSync(abs, next, 'utf8');
  }
}

console.log(
  `wrap-api-responses (${apply ? 'APPLY' : 'DRY-RUN'}) | filesChanged=${filesChanged} | ` +
    `jsonLiteral=${totals.jsonLiteral} | jsonTemplate=${totals.jsonTemplate} | ` +
    `newErrorTemplate=${totals.newErrorTemplate} | helperTemplate=${totals.helperTemplate} | skipped=${totals.skipped}`,
);
