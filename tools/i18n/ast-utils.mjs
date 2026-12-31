// Shared AST utilities for AVATEAM i18n extraction, wrapping, and CI checking.
// Uses workspace-installed `vue/compiler-sfc` and `typescript` (zero extra deps).

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

export const REPO_ROOT = path.resolve(new URL('../..', import.meta.url).pathname);

const webRequire = createRequire(path.join(REPO_ROOT, 'apps/web/package.json'));
const rootRequire = createRequire(path.join(REPO_ROOT, 'package.json'));

export const sfc = webRequire('vue/compiler-sfc');
export const ts = rootRequire('typescript');

export const CYRILLIC_RE = /[А-Яа-яЁё]/;
export const CONTEXT_SEP = '\u0004';
export const PLACEHOLDER_RE = /(?<!\{)\{([a-zA-Z0-9_]+)\}(?!\})/g;

// Vue template NodeTypes (from @vue/compiler-core)
export const VUE_NODE = {
  ROOT: 0,
  ELEMENT: 1,
  TEXT: 2,
  COMMENT: 3,
  SIMPLE_EXPRESSION: 4,
  INTERPOLATION: 5,
  ATTRIBUTE: 6,
  DIRECTIVE: 7,
  COMPOUND_EXPRESSION: 8,
};

/** Presentation HTML/component attributes whose static Cyrillic text is user-facing. */
export const TRANSLATABLE_ATTRS = new Set([
  'title',
  'placeholder',
  'aria-label',
  'aria-description',
  'aria-roledescription',
  'alt',
  'label',
  'description',
  'tooltip',
  'hint',
  'caption',
  'heading',
  'subheading',
  'subtitle',
  'summary',
  'empty-text',
  'empty-title',
  'empty-description',
  'confirm-label',
  'cancel-label',
  'confirm-text',
  'cancel-text',
  'ok-text',
  'action-label',
  'trigger-label',
  'badge',
  'prefix',
  'suffix',
  'text',
  'message',
  'help',
  'helper',
  'header',
  'effect',
  'scope',
  'undo',
  'what',
  'action',
  'back-label',
  'fallback-name',
]);

/** Extract sorted unique `{placeholder}` names from a translation string. */
export function extractPlaceholders(str) {
  const out = new Set();
  for (const m of str.matchAll(PLACEHOLDER_RE)) out.add(m[1]);
  return [...out].sort();
}

/** Recursively list matching source files, excluding tests/dist/node_modules/ee. */
export function walkSourceFiles(relDir, exts = ['.vue', '.ts']) {
  const abs = path.join(REPO_ROOT, relDir);
  if (!fs.existsSync(abs)) return [];
  const results = [];
  const skipDirs = new Set(['node_modules', 'dist', '__tests__', 'ee', 'test', 'e2e', 'i18n']);
  function visit(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (skipDirs.has(entry.name)) continue;
        visit(path.join(dir, entry.name));
      } else if (entry.isFile()) {
        if (!exts.some((e) => entry.name.endsWith(e))) continue;
        if (entry.name.includes('.test.') || entry.name.includes('.spec.')) continue;
        results.push(path.join(dir, entry.name));
      }
    }
  }
  visit(abs);
  return results.sort();
}

/** True if the source line of `pos` has an `i18n-ignore` comment (same or previous line). */
export function hasIgnoreComment(sourceText, pos) {
  const lineStart = sourceText.lastIndexOf('\n', pos - 1) + 1;
  const lineEnd = sourceText.indexOf('\n', pos);
  const currLine = sourceText.slice(lineStart, lineEnd === -1 ? sourceText.length : lineEnd);
  if (currLine.includes('i18n-ignore')) return true;
  if (lineStart > 1) {
    const prevStart = sourceText.lastIndexOf('\n', lineStart - 2) + 1;
    const prevLine = sourceText.slice(prevStart, lineStart - 1);
    if (prevLine.includes('i18n-ignore')) return true;
  }
  return false;
}

const LOG_RECEIVERS = new Set(['console', 'lg', 'logger', 'log', 'debug']);
const LOG_METHODS = new Set(['log', 'info', 'warn', 'error', 'debug', 'trace', 'fatal']);

/** True when a TS node sits inside a logger/console/SQL/RegExp/type/import context. */
export function isExcludedTsContext(node) {
  let cur = node.parent;
  while (cur) {
    if (
      ts.isImportDeclaration(cur) ||
      ts.isExportDeclaration(cur) ||
      ts.isTypeNode(cur) ||
      ts.isInterfaceDeclaration(cur) ||
      ts.isTypeAliasDeclaration(cur)
    ) {
      return true;
    }
    if (ts.isCallExpression(cur)) {
      const expr = cur.expression;
      // new RegExp / RegExp(...)
      if (ts.isIdentifier(expr) && expr.text === 'RegExp') return true;
      // console.log / lg.info / logger.warn / db.query
      if (ts.isPropertyAccessExpression(expr)) {
        const prop = expr.name.text;
        const recv = ts.isIdentifier(expr.expression) ? expr.expression.text : '';
        if (LOG_RECEIVERS.has(recv) && LOG_METHODS.has(prop)) return true;
        if (prop === 'query' || prop === 'exec' || prop === 'prepare') return true;
      }
    }
    if (ts.isNewExpression(cur)) {
      if (ts.isIdentifier(cur.expression) && cur.expression.text === 'RegExp') return true;
    }
    cur = cur.parent;
  }
  return false;
}

/** True when string literal is a comparison / lookup / switch case operand (business logic, not UI). */
export function isLogicComparisonLiteral(node) {
  const p = node.parent;
  if (!p) return false;
  if (ts.isCaseClause(p) && p.expression === node) return true;
  if (ts.isBinaryExpression(p)) {
    const op = p.operatorToken.kind;
    if (
      op === ts.SyntaxKind.EqualsEqualsEqualsToken ||
      op === ts.SyntaxKind.ExclamationEqualsEqualsToken ||
      op === ts.SyntaxKind.EqualsEqualsToken ||
      op === ts.SyntaxKind.ExclamationEqualsToken
    ) {
      return true;
    }
  }
  if (ts.isCallExpression(p) && ts.isPropertyAccessExpression(p.expression)) {
    const m = p.expression.name.text;
    if (
      m === 'includes' ||
      m === 'startsWith' ||
      m === 'endsWith' ||
      m === 'indexOf' ||
      m === 'lastIndexOf' ||
      m === 'localeCompare' ||
      m === 'match' ||
      m === 'test' ||
      m === 'replace' ||
      m === 'replaceAll' ||
      m === 'split' ||
      m === 'has' ||
      m === 'get' ||
      m === 'delete'
    ) {
      return true;
    }
  }
  if (ts.isElementAccessExpression(p) && p.argumentExpression === node) return true;
  if (ts.isPropertyAssignment(p) && p.name === node) return true;
  return false;
}

/** True if node is already the first argument of t/tc/i18n/$t/$tc or inside tp/pluralize/pluralRu. */
export function isAlreadyTranslatedArg(node) {
  const p = node.parent;
  if (!p) return false;
  // Inside array literal passed to tp(n, ['a','b','c'], ['x','y']) or pluralize(...)
  if (ts.isArrayLiteralExpression(p) && p.parent && ts.isCallExpression(p.parent)) {
    const c2 = ts.isIdentifier(p.parent.expression)
      ? p.parent.expression.text
      : ts.isPropertyAccessExpression(p.parent.expression)
        ? p.parent.expression.name.text
        : '';
    if (c2 === 'tp' || c2 === '$tp' || c2 === 'pluralize') return true;
  }
  if (!ts.isCallExpression(p)) return false;
  const callee = ts.isIdentifier(p.expression)
    ? p.expression.text
    : ts.isPropertyAccessExpression(p.expression)
      ? p.expression.name.text
      : '';
  if (callee === 't' || callee === '$t' || callee === 'tr' || callee === '_t' || callee === '_tr' || callee === 'i18n' || callee === 'ht') return p.arguments[0] === node;
  if (callee === 'tc' || callee === '$tc' || callee === 'bi') return p.arguments[0] === node || p.arguments[1] === node;
  if (callee === 'tp' || callee === '$tp' || callee === 'pluralize' || callee === 'pluralRu') return true;
  return false;
}

/** Load all EN catalog entries across `packages/shared/src/i18n/locales/en/*.ts` via TS AST. */
export function loadEnCatalogFromShards() {
  const shardDir = path.join(REPO_ROOT, 'packages/shared/src/i18n/locales/en');
  const entries = new Map();
  const duplicates = [];
  if (!fs.existsSync(shardDir)) return { entries, duplicates, shards: [] };
  const shards = fs.readdirSync(shardDir).filter((f) => f.endsWith('.ts')).sort();

  for (const file of shards) {
    const abs = path.join(shardDir, file);
    const code = fs.readFileSync(abs, 'utf8');
    const sf = ts.createSourceFile(abs, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);

    function visit(node) {
      if (ts.isPropertyAssignment(node)) {
        const keyNode = node.name;
        const valNode = node.initializer;
        let key = null;
        if (ts.isStringLiteral(keyNode) || ts.isNoSubstitutionTemplateLiteral(keyNode)) {
          key = keyNode.text;
        }
        let val = null;
        if (ts.isStringLiteral(valNode) || ts.isNoSubstitutionTemplateLiteral(valNode)) {
          val = valNode.text;
        }
        if (key !== null && val !== null) {
          const prev = entries.get(key);
          if (prev !== undefined && prev.value !== val) {
            duplicates.push({ key, first: prev, second: { value: val, shard: file } });
          }
          entries.set(key, { value: val, shard: file });
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(sf);
  }
  return { entries, duplicates, shards };
}

/** Extract static string literal value if simple literal, else null. */
export function staticStringValue(node) {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  return null;
}

const constEnvCache = new Map();
let contractKindsCache = null;

function loadContractKindsSummary() {
  if (contractKindsCache !== null) return contractKindsCache;
  const contractsPath = path.join(REPO_ROOT, 'packages/shared/src/contracts.ts');
  if (!fs.existsSync(contractsPath)) {
    contractKindsCache = '';
    return contractKindsCache;
  }
  const code = fs.readFileSync(contractsPath, 'utf8');
  const sf = ts.createSourceFile(contractsPath, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const pairs = [];
  function visit(node) {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === 'CONTRACT_KINDS' && node.initializer) {
      let obj = node.initializer;
      if (ts.isCallExpression(obj) && obj.arguments[0]) obj = obj.arguments[0];
      if (ts.isObjectLiteralExpression(obj)) {
        for (const prop of obj.properties) {
          if (!ts.isPropertyAssignment(prop) || !ts.isObjectLiteralExpression(prop.initializer)) continue;
          const keyName = ts.isIdentifier(prop.name) ? prop.name.text : staticStringValue(prop.name);
          if (!keyName) continue;
          for (const inner of prop.initializer.properties) {
            if (ts.isPropertyAssignment(inner) && ts.isIdentifier(inner.name) && inner.name.text === 'label') {
              const label = staticStringValue(inner.initializer);
              if (label) pairs.push(`${keyName} — ${label}`);
            }
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);
  contractKindsCache = pairs.join('; ');
  return contractKindsCache;
}

function resolveRelativeTsFile(fromFile, specifier) {
  if (!specifier.startsWith('.')) return null;
  const base = path.resolve(path.dirname(fromFile), specifier);
  const candidates = [
    base.replace(/\.js$/, '.ts'),
    `${base}.ts`,
    path.join(base, 'index.ts'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
  }
  return null;
}

function buildFileConstEnv(filePath, sf, visiting = new Set()) {
  if (constEnvCache.has(filePath)) return constEnvCache.get(filePath);
  if (visiting.has(filePath)) return new Map();
  visiting.add(filePath);
  const env = new Map();

  const imports = new Map(); // localName -> { targetFile, exportedName }
  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
      const spec = stmt.moduleSpecifier.text;
      const bindings = stmt.importClause?.namedBindings;
      if (!bindings || !ts.isNamedImports(bindings)) continue;
      const targetFile = resolveRelativeTsFile(filePath, spec);
      if (targetFile) {
        for (const el of bindings.elements) {
          const exportedName = el.propertyName ? el.propertyName.text : el.name.text;
          imports.set(el.name.text, { targetFile, exportedName });
        }
      }
    }
  }

  for (const stmt of sf.statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    for (const decl of stmt.declarationList.declarations) {
      if (!ts.isIdentifier(decl.name) || !decl.initializer) continue;
      const name = decl.name.text;
      const init = decl.initializer;
      const val = evalStaticStringExpr(init, env, imports, visiting);
      if (val !== null) {
        env.set(name, val);
      } else if (
        ts.isCallExpression(init) &&
        init.getText(sf).includes('CONTRACT_KIND_KEYS') &&
        init.getText(sf).includes('CONTRACT_KINDS')
      ) {
        const summary = loadContractKindsSummary();
        if (summary) env.set(name, summary);
      }
    }
  }

  // Also expose imported primitive constants directly in env for expression lookup
  for (const [localName, info] of imports) {
    if (env.has(localName)) continue;
    const importedVal = lookupExportedConst(info.targetFile, info.exportedName, visiting);
    if (importedVal !== null) env.set(localName, importedVal);
  }
  visiting.delete(filePath);
  constEnvCache.set(filePath, env);
  return env;
}

function lookupExportedConst(filePath, exportedName, visiting) {
  if (visiting.has(filePath) || !fs.existsSync(filePath)) return null;
  let env = constEnvCache.get(filePath);
  if (!env) {
    const code = fs.readFileSync(filePath, 'utf8');
    const sf = ts.createSourceFile(filePath, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    env = buildFileConstEnv(filePath, sf, visiting);
  }
  return env.has(exportedName) ? env.get(exportedName) : null;
}

/** Statically evaluate string/numeric literals, `+` concatenations, and constant-interpolated templates. */
function evalStaticStringExpr(node, env, imports, visiting = new Set()) {
  if (!node) return null;
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) {
    return evalStaticStringExpr(node.expression, env, imports, visiting);
  }
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isNumericLiteral(node)) return node.text;
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(node.operand)) {
    return `-${node.operand.text}`;
  }
  if (ts.isIdentifier(node)) {
    if (env.has(node.text)) return env.get(node.text);
    const imp = imports?.get(node.text);
    if (imp) {
      const val = lookupExportedConst(imp.targetFile, imp.exportedName, visiting);
      if (val !== null) {
        env.set(node.text, val);
        return val;
      }
    }
    return null;
  }
  if (ts.isBinaryExpression(node)) {
    const op = node.operatorToken.kind;
    if (op === ts.SyntaxKind.PlusToken) {
      const left = evalStaticStringExpr(node.left, env, imports, visiting);
      const right = evalStaticStringExpr(node.right, env, imports, visiting);
      if (left !== null && right !== null) return `${left}${right}`;
      return null;
    }
    if (
      op === ts.SyntaxKind.AsteriskToken ||
      op === ts.SyntaxKind.MinusToken ||
      op === ts.SyntaxKind.SlashToken
    ) {
      const left = evalStaticStringExpr(node.left, env, imports, visiting);
      const right = evalStaticStringExpr(node.right, env, imports, visiting);
      const l = left !== null ? Number(left) : NaN;
      const r = right !== null ? Number(right) : NaN;
      if (Number.isFinite(l) && Number.isFinite(r)) {
        if (op === ts.SyntaxKind.AsteriskToken) return String(l * r);
        if (op === ts.SyntaxKind.MinusToken) return String(l - r);
        if (op === ts.SyntaxKind.SlashToken && r !== 0) return String(l / r);
      }
      return null;
    }
  }
  if (ts.isTemplateExpression(node)) {
    let out = node.head.text;
    for (const span of node.templateSpans) {
      const part = evalStaticStringExpr(span.expression, env, imports, visiting);
      if (part === null) return null;
      out += `${part}${span.literal.text}`;
    }
    return out;
  }
  return null;
}

function isMcpSourceFile(filePath) {
  const norm = filePath.replace(/\\/g, '/');
  return norm.includes('/apps/api/src/mcp/') || norm.startsWith('apps/api/src/mcp/');
}

/** Extract all i18n keys (`t`, `$t`, `tc`, `$tc`, `i18n`, static Zod/API errors, MCP descriptions) from TS code. */
export function extractKeysFromTs(code, filePath, { includeZodAndErrors = false } = {}) {
  const sf = ts.createSourceFile(filePath, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const keys = [];
  const ZOD_METHODS = new Set([
    'min', 'max', 'length', 'email', 'url', 'uuid', 'guid', 'regex', 'datetime',
    'date', 'refine', 'strictObject', 'int', 'positive', 'nonnegative', 'finite',
  ]);
  const API_ERROR_HELPERS = new Set([
    'httpError', 'badRequest', 'forbidden', 'notFound', 'FORBIDDEN',
  ]);
  const scanMcp = includeZodAndErrors && isMcpSourceFile(filePath);
  const constEnv = scanMcp ? buildFileConstEnv(filePath, sf) : null;

  function visit(node) {
    if (ts.isCallExpression(node)) {
      const callee = ts.isIdentifier(node.expression)
        ? node.expression.text
        : ts.isPropertyAccessExpression(node.expression)
          ? node.expression.name.text
          : '';

      if (callee === 't' || callee === '$t' || callee === 'tr' || callee === '_t' || callee === '_tr' || callee === 'i18n') {
        const arg0 = node.arguments[0];
        const val = arg0 ? staticStringValue(arg0) : null;
        if (val && CYRILLIC_RE.test(val)) {
          keys.push({ key: val, file: filePath, kind: callee });
        }
      } else if (callee === 'tc' || callee === '$tc') {
        const ctx = node.arguments[0] ? staticStringValue(node.arguments[0]) : null;
        const msg = node.arguments[1] ? staticStringValue(node.arguments[1]) : null;
        if (ctx && msg && CYRILLIC_RE.test(msg)) {
          keys.push({ key: `${ctx}${CONTEXT_SEP}${msg}`, file: filePath, kind: callee });
        }
      } else if (includeZodAndErrors) {
        // Zod validator messages
        if (ZOD_METHODS.has(callee)) {
          for (const arg of node.arguments) {
            const val = staticStringValue(arg);
            if (val && CYRILLIC_RE.test(val)) {
              keys.push({ key: val, file: filePath, kind: 'zod' });
            } else if (ts.isObjectLiteralExpression(arg)) {
              for (const prop of arg.properties) {
                if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name)) {
                  if (prop.name.text === 'message' || prop.name.text === 'error') {
                    const v = staticStringValue(prop.initializer);
                    if (v && CYRILLIC_RE.test(v)) keys.push({ key: v, file: filePath, kind: 'zod' });
                  }
                }
              }
            }
          }
        }
        // ctx.addIssue({ message: '...' })
        if (callee === 'addIssue' && node.arguments[0] && ts.isObjectLiteralExpression(node.arguments[0])) {
          for (const prop of node.arguments[0].properties) {
            if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name) && prop.name.text === 'message') {
              const v = staticStringValue(prop.initializer);
              if (v && CYRILLIC_RE.test(v)) keys.push({ key: v, file: filePath, kind: 'zod' });
            }
          }
        }
        // res.status(...).json({ error: '...' })
        if (callee === 'json' && node.arguments[0] && ts.isObjectLiteralExpression(node.arguments[0])) {
          for (const prop of node.arguments[0].properties) {
            if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name) && prop.name.text === 'error') {
              const v = staticStringValue(prop.initializer);
              if (v && CYRILLIC_RE.test(v)) keys.push({ key: v, file: filePath, kind: 'api-error' });
            }
          }
        }
        // httpError(400, '...'), badRequest('...'), FORBIDDEN('...'), etc.
        if (API_ERROR_HELPERS.has(callee)) {
          for (const arg of node.arguments) {
            const v = staticStringValue(arg);
            if (v && CYRILLIC_RE.test(v)) keys.push({ key: v, file: filePath, kind: 'api-error' });
          }
        }
      }
    } else if (includeZodAndErrors && ts.isNewExpression(node)) {
      if (ts.isIdentifier(node.expression) && node.expression.text === 'Error' && node.arguments?.[0]) {
        const v = staticStringValue(node.arguments[0]);
        if (v && CYRILLIC_RE.test(v)) keys.push({ key: v, file: filePath, kind: 'error' });
      } else if (ts.isIdentifier(node.expression) && node.expression.text === 'InvalidToolArgs') {
        const arg0 = node.arguments?.[0];
        const v = arg0 ? staticStringValue(arg0) : null;
        if (v && CYRILLIC_RE.test(v)) keys.push({ key: v, file: filePath, kind: 'mcp-error' });
        const arg1 = node.arguments?.[1];
        if (arg1 && ts.isObjectLiteralExpression(arg1)) {
          for (const prop of arg1.properties) {
            if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name) && prop.name.text === 'hint') {
              const h = staticStringValue(prop.initializer);
              if (h && CYRILLIC_RE.test(h)) keys.push({ key: h, file: filePath, kind: 'mcp-error' });
            }
          }
        }
      }
    } else if (scanMcp && ts.isPropertyAssignment(node) && ts.isIdentifier(node.name)) {
      if (node.name.text === 'description') {
        const v = evalStaticStringExpr(node.initializer, constEnv, null);
        if (v && CYRILLIC_RE.test(v)) {
          keys.push({ key: v, file: filePath, kind: 'mcp-desc' });
        }
      }
    } else if (scanMcp && ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === 'KEY_TOOL_GROUPS') {
      if (node.initializer && ts.isArrayLiteralExpression(node.initializer)) {
        for (const el of node.initializer.elements) {
          if (!ts.isObjectLiteralExpression(el)) continue;
          for (const prop of el.properties) {
            if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name) && prop.name.text === 'name') {
              const v = staticStringValue(prop.initializer);
              if (v && CYRILLIC_RE.test(v)) {
                keys.push({ key: v, file: filePath, kind: 'mcp-group' });
              }
            }
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);
  return keys;
}

/** Extract all i18n keys from a `.vue` file (template expressions + script blocks). */
export function extractKeysFromVue(code, filePath, opts = {}) {
  const { descriptor } = sfc.parse(code, { filename: filePath });
  const keys = [];
  if (descriptor.script?.content) {
    keys.push(...extractKeysFromTs(descriptor.script.content, filePath, opts));
  }
  if (descriptor.scriptSetup?.content) {
    keys.push(...extractKeysFromTs(descriptor.scriptSetup.content, filePath, opts));
  }
  if (descriptor.template?.ast) {
    const exprs = [];
    function walkTpl(node) {
      if (!node) return;
      if (node.type === VUE_NODE.INTERPOLATION && node.content?.content) {
        exprs.push(node.content.content);
      } else if (node.type === VUE_NODE.ELEMENT) {
        for (const prop of node.props ?? []) {
          if (prop.type === VUE_NODE.DIRECTIVE && prop.exp?.content) {
            exprs.push(prop.exp.content);
          }
        }
        for (const child of node.children ?? []) walkTpl(child);
      } else if (Array.isArray(node.children)) {
        for (const child of node.children) walkTpl(child);
      }
    }
    walkTpl(descriptor.template.ast);
    if (exprs.length) {
      const synthetic = exprs.map((e) => `(${e});`).join('\n');
      keys.push(...extractKeysFromTs(synthetic, filePath, opts));
    }
  }
  return keys;
}
