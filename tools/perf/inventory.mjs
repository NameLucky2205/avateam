#!/usr/bin/env node
// Static references, not proof that a request runs on screen opening.
import ts from 'typescript';
import { readdir, readFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const root = process.cwd();
const files = async dir => {
  const found = [];
  for (const item of await readdir(dir, { withFileTypes: true })) {
    if (['node_modules', 'dist'].includes(item.name)) continue;
    const file = path.join(dir, item.name);
    if (item.isDirectory()) found.push(...await files(file));
    else if (/\.(ts|vue)$/.test(file) && !/\.(test|spec)\.ts$/.test(file)) found.push(file);
  }
  return found.sort();
};
function source(file, text) {
  const script = file.endsWith('.vue') ? /<script\b[^>]*>([\s\S]*?)<\/script>/.exec(text) : null;
  const code = script ? script[1] : text;
  const offset = script ? text.slice(0, script.index + script[0].indexOf('>') + 1).split('\n').length - 1 : 0;
  return { ast: ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true), offset };
}
function visit(node, fn) { fn(node); ts.forEachChild(node, child => visit(child, fn)); }
function literal(node, ast) {
  return node && (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) ? node.getText(ast) : null;
}
const relative = file => path.relative(root, file);
const apiFile = path.join(root, 'apps/web/src/api.ts');
const apiSource = source(apiFile, await readFile(apiFile, 'utf8')).ast;
const wrappers = new Map();
function wrappersIn(object, prefix) {
  for (const prop of object.properties) {
    if (!ts.isPropertyAssignment(prop)) continue;
    const name = `${prefix}.${prop.name.getText(apiSource).replaceAll("'", '')}`;
    if (ts.isObjectLiteralExpression(prop.initializer)) wrappersIn(prop.initializer, name);
    else visit(prop.initializer, node => {
      if (!ts.isCallExpression(node) || node.expression.getText(apiSource) !== 'req') return;
      const request = literal(node.arguments[0], apiSource);
      if (!request) return;
      const options = node.arguments[1];
      const method = options && ts.isObjectLiteralExpression(options)
        ? options.properties.find(p => ts.isPropertyAssignment(p) && p.name.getText(apiSource) === 'method') : null;
      const entry = { method: method ? method.initializer.text : 'GET', request,
        file: relative(apiFile), line: apiSource.getLineAndCharacterOfPosition(node.getStart()).line + 1 };
      const entries = wrappers.get(name) || []; entries.push(entry); wrappers.set(name, entries);
    });
  }
}
visit(apiSource, node => {
  if (ts.isVariableDeclaration(node) && node.name.getText(apiSource) === 'api' && node.initializer && ts.isObjectLiteralExpression(node.initializer)) wrappersIn(node.initializer, 'api');
});
const routes = [], mounts = [], screens = [];
for (const file of await files(path.join(root, 'apps/api/src'))) {
  const { ast } = source(file, await readFile(file, 'utf8'));
  visit(ast, node => {
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return;
    const method = node.expression.name.text;
    const receiver = node.expression.expression.getText(ast);
    if (!/^(app|router|\w+Router)$/.test(receiver)) return;
    const route = literal(node.arguments[0], ast);
    if (!route) return;
    const entry = { receiver, method: method.toUpperCase(), pathExpression: route,
      file: relative(file), line: ast.getLineAndCharacterOfPosition(node.getStart()).line + 1 };
    if (['get', 'post', 'put', 'patch', 'delete', 'head'].includes(method)) routes.push(entry);
    if (method === 'use') mounts.push({ ...entry, handlers: node.arguments.slice(1).map(n => n.getText(ast).slice(0, 150)) });
  });
}
for (const file of await files(path.join(root, 'apps/web/src'))) {
  if (file === apiFile) continue;
  const { ast, offset } = source(file, await readFile(file, 'utf8'));
  const refs = [];
  visit(ast, node => {
    if (!ts.isCallExpression(node)) return;
    const expression = node.expression.getText(ast);
    const common = { line: ast.getLineAndCharacterOfPosition(node.getStart()).line + 1 + offset, expression };
    if (expression.startsWith('api.')) refs.push({ ...common, requests: wrappers.get(expression) || [], unresolved: !wrappers.has(expression) });
    else if (['req', 'fetch'].includes(expression)) {
      const request = literal(node.arguments[0], ast);
      if (request?.includes('/api/')) refs.push({ ...common, directPathExpression: request });
    }
  });
  if (refs.length) screens.push({ file: relative(file), references: refs });
}
const result = { revision: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  scope: 'apps/api/src and apps/web/src, excluding tests and dependencies',
  limitations: ['Static references include mutations and actions, not only opening requests.',
    'Helpers, aliases, dynamic dispatch and imported routers may need manual tracing.',
    'Route paths are local expressions; mounts are listed separately, not guessed.',
    'Inventory is not runtime coverage or an authorization to call every endpoint.'],
  routes, mounts, apiWrappers: Object.fromEntries(wrappers), screens };
await mkdir('reports/performance', { recursive: true });
await writeFile('reports/performance/api-screen-inventory.json', JSON.stringify(result, null, 2));
console.log(JSON.stringify({ routes: routes.length, mounts: mounts.length, wrappers: wrappers.size, frontendFiles: screens.length }));
