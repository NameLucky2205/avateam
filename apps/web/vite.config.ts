import { defineConfig, loadEnv, type UserConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import tailwindcss from '@tailwindcss/vite';
import type { InlineConfig as VitestInlineConfig } from 'vitest/node';
import { existsSync, readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { fileURLToPath, URL } from 'node:url';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

/** Версия выпуска из корневого package.json: её видно в разделах и в /api/health. */
const semver = (JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string }).version;
/**
 * Коммит сборки (#271) из build-info.json, который пишет задание выкладки: та же
 * сборка, что у API, — «0.0.4+67ab629d». Локально файла нет — только номер.
 */
const commit = (() => {
  try {
    const raw = JSON.parse(readFileSync(new URL('../../build-info.json', import.meta.url), 'utf8')) as { commit?: unknown };
    return typeof raw.commit === 'string' && /^[0-9a-f]{40}$/.test(raw.commit) ? raw.commit : null;
  } catch { return null; }
})();
const appVersion = commit ? `${semver}+${commit.slice(0, 8)}` : semver;

// `test` is a Vitest extension of Vite's config. We type it explicitly here
// instead of importing `defineConfig` from `vitest/config`, because Vitest
// bundles its own (older) Vite types which clash with this workspace's Vite 6
// plugin types. Typing only the `test` block keeps the plugin types clean.
export default defineConfig(({ mode }): UserConfig & { test: VitestInlineConfig } => {
  const env = loadEnv(mode, repoRoot, '');
  const apiPort = process.env.API_PORT || env.API_PORT || '4000';
  const requestedEdition = (process.env.AVATEAM_EDITION || env.AVATEAM_EDITION || '').trim().toLowerCase();
  const rawDefaultLocale = (process.env.VITE_DEFAULT_LOCALE || env.VITE_DEFAULT_LOCALE || '').trim().toLowerCase();
  const defaultLocale = rawDefaultLocale === 'en' || rawDefaultLocale === 'ru'
    ? rawDefaultLocale
    : (requestedEdition === 'community' ? 'en' : 'ru');
  const eeRegistryPath = fileURLToPath(new URL('./ee/registry.ts', import.meta.url));
  const editionRegistryPath = requestedEdition !== 'community' && existsSync(eeRegistryPath)
    ? eeRegistryPath
    : fileURLToPath(new URL('./src/edition/community-registry.ts', import.meta.url));

  return {
    plugins: [
      vue(),
      tailwindcss(),
      {
        name: 'avateam-default-locale-html',
        transformIndexHtml: {
          order: 'pre',
          handler(html) {
            return html.replace(/%VITE_DEFAULT_LOCALE%/g, defaultLocale);
          },
        },
      },
    ],
    define: {
      __APP_VERSION__: JSON.stringify(appVersion),
      ...(mode !== 'test' ? { 'import.meta.env.VITE_DEFAULT_LOCALE': JSON.stringify(defaultLocale) } : {}),
    },
    resolve: {
      // В рабочей копии значки доступны сразу после установки, до выпуска пакета в dist.
      alias: [
        { find: '@', replacement: fileURLToPath(new URL('./src', import.meta.url)) },
        { find: /^@edition$/, replacement: editionRegistryPath },
        { find: /^@avateam\/design-kit$/, replacement: fileURLToPath(new URL('../../packages/design-kit/src/index.ts', import.meta.url)) },
        { find: /^@avateam\/design-kit\/vue$/, replacement: fileURLToPath(new URL('../../packages/design-kit/src/vue.ts', import.meta.url)) },
        { find: /^@avateam\/design-kit\/manifest$/, replacement: fileURLToPath(new URL('../../packages/design-kit/src/manifest.ts', import.meta.url)) },
        { find: /^@avateam\/design-kit\/elements$/, replacement: fileURLToPath(new URL('../../packages/design-kit/src/elements.ts', import.meta.url)) },
      ]
    },
    build: {
      /**
       * Ручное разбиение вендора на куски ОТКЛЮЧЕНО.
       *
       * Оно давало заметный выигрыш в кэшировании, но развело по разным кускам
       * взаимозависимые модули, и приложение падало на старте с «Cannot access
       * before initialization»: кусок обращался к значению из другого куска
       * раньше, чем тот успевал выполниться. Возвращать — только с проверкой
       * запуска в браузере, а не одной сборкой.
       */
    },
    server: {
      port: 5173,
      proxy: { '/api': `http://localhost:${apiPort}` }
    },
    test: {
      environment: 'node',
      include: ['src/**/*.{test,spec}.ts'],
      setupFiles: ['./src/test-setup.ts'],
      // Vitest 4 по умолчанию поднимает по воркеру на каждое ядро (16 на ноутбуке),
      // от чего тяжёлые happy-dom/jsdom сьюты упираются в 5s таймаут.
      maxWorkers: Math.min(6, availableParallelism()),
    }
  };
});
