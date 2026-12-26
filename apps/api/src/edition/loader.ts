import { createCommunityPlugin } from './community.js';
import type { EditionPlugin } from './contract.js';

/**
 * Dynamic specifiers for the optional proprietary Enterprise module.
 * Kept as runtime strings so CE builds (where the enterprise overlay is stripped)
 * and tsconfig.build.json (rootDir: "src") compile cleanly without TS2307/TS6059.
 * Tries compiled dist sibling (`../ee/index.js`) first, then source-tree (`../../ee/index.js`).
 */
const ENTERPRISE_ENTRY_SPECIFIERS = ['../ee/index.js', '../../ee/index.js'] as const;

async function importDefaultEnterprise(): Promise<unknown> {
  let lastErr: unknown;
  for (const specifier of ENTERPRISE_ENTRY_SPECIFIERS) {
    try {
      return await import(specifier);
    } catch (err: unknown) {
      if (isModuleNotFoundError(err)) {
        lastErr = err;
        continue;
      }
      throw err;
    }
  }
  throw lastErr ?? Object.assign(new Error('Cannot find enterprise edition entry'), { code: 'ERR_MODULE_NOT_FOUND' });
}

interface EnterpriseModuleExports {
  readonly createEnterprisePlugin: (options?: { readonly env?: NodeJS.ProcessEnv }) => EditionPlugin;
}

export interface LoadEditionOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly importEnterprise?: () => Promise<unknown>;
}

let activePlugin: EditionPlugin | null = null;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isEnterpriseModule(mod: unknown): mod is EnterpriseModuleExports {
  return isRecord(mod) && typeof mod.createEnterprisePlugin === 'function';
}

function isModuleNotFoundError(err: unknown): boolean {
  if (!isRecord(err)) return false;
  const code = typeof err.code === 'string' ? err.code : '';
  if (code === 'ERR_MODULE_NOT_FOUND' || code === 'MODULE_NOT_FOUND') {
    return true;
  }
  const message = typeof err.message === 'string' ? err.message : '';
  return (
    message.includes('Failed to load url') &&
    message.includes('ee/index')
  ) || (
    message.includes('Cannot find module') &&
    message.includes('ee/index')
  );
}

/**
 * Load the active edition plugin.
 *
 * This is the ONLY module in src/ permitted to dynamically import the optional
 * Enterprise edition entry. When AVATEAM_EDITION=community or when the enterprise
 * module is absent (Community Edition OSS export), it falls back cleanly to Community.
 */
export async function loadEditionPlugin(
  options: LoadEditionOptions = {},
): Promise<EditionPlugin> {
  const env = options.env ?? process.env;
  const requestedEdition = (env.AVATEAM_EDITION ?? '').trim().toLowerCase();

  if (requestedEdition === 'community') {
    const community = createCommunityPlugin();
    activePlugin = community;
    return community;
  }

  try {
    const loader = options.importEnterprise ?? importDefaultEnterprise;
    const mod = await loader();
    if (!isEnterpriseModule(mod)) {
      throw new Error('Модуль Enterprise не экспортирует createEnterprisePlugin');
    }
    const enterprise = mod.createEnterprisePlugin({ env });
    activePlugin = enterprise;
    return enterprise;
  } catch (err: unknown) {
    if (isModuleNotFoundError(err)) {
      const community = createCommunityPlugin();
      activePlugin = community;
      return community;
    }
    throw err;
  }
}

/**
 * Return the currently loaded EditionPlugin, lazily defaulting to Community Edition
 * if loadEditionPlugin() has not yet been invoked.
 */
export function getEditionPlugin(): EditionPlugin {
  if (activePlugin === null) {
    activePlugin = createCommunityPlugin();
  }
  return activePlugin;
}

/**
 * Override or reset (pass null) the active EditionPlugin in tests.
 */
export function setEditionPluginForTest(plugin: EditionPlugin | null): void {
  activePlugin = plugin;
}
