#!/usr/bin/env node
import { cp, mkdir, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, '..');
const assetsRoot = path.join(pkgRoot, 'assets');

const [cmd, targetArg] = process.argv.slice(2);

function printUsage() {
  console.warn(
    [
      '@avateam/design-kit CLI (V5-B v2.4)',
      '',
      'Usage:',
      '  npx avateam-design-kit copy-assets <publicDir>',
      '    Copies standalone V5-B vector SVG icons to <publicDir>/icons/svg/ (Figma-ready) and V5-B logos to <publicDir>/',
      '  npx avateam-design-kit list',
      '    Lists all bundled V5-B vector icons',
      '  npx avateam-design-kit components',
      '    Prints the UI-Kit component catalog for developers and AI agents',
      '  npx avateam-design-kit manifest',
      '    Outputs the full machine-readable UI-Kit manifest JSON to stdout',
    ].join('\n'),
  );
}

async function loadManifest() {
  const distPath = path.join(pkgRoot, 'dist', 'manifest.js');
  if (!existsSync(distPath)) {
    console.error('Error: package not built yet. Run `pnpm --filter @avateam/design-kit build` first.');
    process.exit(1);
  }
  const mod = await import(pathToFileURL(distPath).href);
  return mod.UI_KIT_MANIFEST;
}

if (!cmd || cmd === '--help' || cmd === '-h') {
  printUsage();
  process.exit(0);
}

if (cmd === 'list') {
  const files = (await readdir(path.join(assetsRoot, 'icons', 'svg')))
    .filter((f) => f.endsWith('.svg'))
    .map((f) => f.replace(/\.svg$/, ''))
    .sort();
  console.warn(`V5-B Vector Glass Icons (${files.length}):`);
  console.warn(files.join(', '));
  process.exit(0);
}

if (cmd === 'manifest') {
  const manifest = await loadManifest();
  process.stdout.write(`${JSON.stringify(manifest, null, 2)}\n`);
  process.exit(0);
}

if (cmd === 'components') {
  const manifest = await loadManifest();
  const lines = [
    `Team ERP UI-Kit v${manifest.version} (${manifest.spectrum}) — ${manifest.components.length} components, ${manifest.iconCount} icons`,
    `Themes: ${manifest.themes.join(', ')} | Densities: ${manifest.densities.join(', ')} | Showcase: ${manifest.showcaseRoute}`,
    '',
    ...manifest.components.map(
      (c) => `  ${c.id.padEnd(20)} ${c.category.padEnd(11)} ${c.importPath.padEnd(36)} ${c.exports.join(', ')}`,
    ),
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
  process.exit(0);
}

if (cmd === 'copy-assets') {
  if (!targetArg) {
    console.error('Error: provide target directory, e.g. `npx avateam-design-kit copy-assets ./public`');
    process.exit(1);
  }
  const destRoot = path.resolve(process.cwd(), targetArg);
  const destSvg = path.join(destRoot, 'icons', 'svg');
  await mkdir(destSvg, { recursive: true });

  await cp(path.join(assetsRoot, 'icons', 'svg'), destSvg, { recursive: true });
  await cp(path.join(assetsRoot, 'logo', 'logo-light.svg'), path.join(destRoot, 'logo.svg'));
  await cp(path.join(assetsRoot, 'logo', 'logo-dark.svg'), path.join(destRoot, 'logo-dark.svg'));
  await cp(path.join(assetsRoot, 'logo', 'favicon.svg'), path.join(destRoot, 'favicon.svg'));

  console.warn(`Copied V5-B vector SVG icons and V5-B logos to ${destRoot}`);
  process.exit(0);
}

console.error(`Unknown command: ${cmd}`);
printUsage();
process.exit(1);
