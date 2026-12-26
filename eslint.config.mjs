// @ts-check
/**
 * Flat ESLint config for the AVATEAM monorepo (ESLint 9).
 *
 * Intent: codify the project's real conventions and catch genuine bugs
 * (unhandled promises, misused async, raw HTML, oversized files) WITHOUT
 * starting a noisy revolution. Stylistic / opinionated rules stay as `warn`
 * or stay off so an existing, unlinted codebase is not buried in errors.
 *
 * Layout:
 *   apps/api      Express + TS   (Node, ESM)   -> type-aware + no-console
 *   apps/web      Vue 3 + Vite   (browser)     -> vue/essential + a11y
 *   packages/shared  TS library                -> type-aware
 *   packages/db   .mjs CLI scripts (Node)      -> console allowed
 */
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import pluginVue from 'eslint-plugin-vue';
import vueParser from 'vue-eslint-parser';
import pluginVueA11y from 'eslint-plugin-vuejs-accessibility';
import globals from 'globals';

const LUCIDE_RESTRICTED_PATTERN = {
  group: ['lucide', 'lucide-*', '@lucide/*'],
  message: 'Значки — только из @/components/icons (набор ДС v3). Нужного нет — добавьте его в набор.',
};

const EE_BOUNDARY_IMPORT_PATTERN = {
  regex: '(?:^|/)ee(?:/|$)',
  message: 'Граница CE/EE: код в src/ не должен статически импортировать проприетарный каталог ee/. Используйте контракт редакции (apps/api/src/edition/ или apps/web/src/edition/).',
};

const EE_DYNAMIC_IMPORT_SYNTAX = {
  selector: 'ImportExpression[source.value=/(^|\\/)ee(\\/|$)/]',
  message: 'Граница CE/EE: динамический import() проприетарного каталога ee/ разрешён только в apps/api/src/edition/loader.ts.',
};

const RLS_BYPASS_IMPORT_PATTERN = {
  regex: '(?:^|/)db(?:\\.[cm]?[jt]s)?$',
  importNames: ['bypassQuery', 'bypassConnect'],
  message: 'bypassQuery и bypassConnect обходят RLS и видят все аккаунты. В прикладном коде используйте pool/tx в контексте runWithAccount; исключения допустимы только для системных и фоновых обходов — см. docs/agent/security.md (раздел «Изоляция аккаунтов»).',
};

const RLS_BYPASS_SYNTAX = [
  {
    selector: 'ImportExpression[source.value=/(^|\\/)db(\\.[cm]?[jt]s)?$/]',
    message: 'Динамический import() модуля db запрещён вне allowlist: он обходит проверку RLS-импортов. Используйте статический import { pool, tx, runWithAccount } из db.js.',
  },
  {
    selector: 'Identifier[name=/^bypass(Query|Connect)$/]',
    message: 'bypassQuery и bypassConnect обходят RLS и запрещены вне allowlist (в том числе через динамический import). Используйте pool/tx в контексте runWithAccount — см. docs/agent/security.md.',
  },
];

export default tseslint.config(
  // 1. Ignore build output, dependencies, config files and legacy artifacts.
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/coverage/**',
      '**/*.config.*',
      'packages/db/legacy/**',
      '**/playwright-report/**',
      '**/test-results/**',
    ],
  },

  // 2. Core ESLint recommended baseline (all lintable files).
  js.configs.recommended,

  // 3. typescript-eslint recommended — syntactic only (no type information),
  //    applied to plain TS files and to <script lang="ts"> inside Vue SFCs.
  {
    files: ['**/*.ts', '**/*.vue'],
    extends: [...tseslint.configs.recommended],
  },

  // 4. Soft-start TypeScript tuning: keep opinionated rules non-blocking.
  {
    files: ['**/*.ts', '**/*.vue'],
    rules: {
      // `any` is discouraged but the codebase still has ~30 uses — surface, don't block.
      '@typescript-eslint/no-explicit-any': 'warn',
      // The API leans on `req.auth!` in 100+ places; non-null assertions are intentional.
      '@typescript-eslint/no-non-null-assertion': 'off',
      // Unused vars are worth cleaning up eventually, but not a merge blocker yet.
      '@typescript-eslint/no-unused-vars': [
        'warn',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' },
      ],
      // Only offender is the idiomatic `DefineComponent<{}, {}, any>` Vue shim.
      '@typescript-eslint/no-empty-object-type': 'warn',
      'max-lines': ['warn', 800],
      // Too noisy to enforce on day one across an existing codebase.
      'max-lines-per-function': 'off',
    },
  },

  // 4b. Core rules that here only fire on intentional / idiomatic code.
  //     Global (also covers packages/db *.mjs), placed late to win any overlap.
  {
    rules: {
      // Deliberate NUL-byte stripping: `.replace(/\x00/g, '')` before Postgres writes.
      'no-control-regex': 'off',
      // Auto-fixable nit (a `let` never reassigned) — advisory only under soft start.
      'prefer-const': 'warn',
      // Keep as error for genuine cases, but ignore the intentional NBSP-in-regex
      // (`/ /` "non-breaking space -> space") and non-code contexts.
      'no-irregular-whitespace': [
        'error',
        { skipStrings: true, skipComments: true, skipTemplates: true, skipRegExps: true },
      ],
    },
  },

  // 5. Vue: essential rules only (genuine correctness), avoiding the large set
  //    of stylistic Priority-B/C rules that would flood 150+ existing SFCs.
  ...pluginVue.configs['flat/essential'],

  // 6. Vue SFC parsing: vue-eslint-parser for the template, tseslint.parser for
  //    <script lang="ts">. Also (re)enable the XSS-sensitive raw-HTML rule.
  {
    files: ['**/*.vue'],
    languageOptions: {
      parser: vueParser,
      parserOptions: {
        parser: tseslint.parser,
        ecmaVersion: 'latest',
        sourceType: 'module',
        extraFileExtensions: ['.vue'],
      },
      globals: { ...globals.browser },
    },
    rules: {
      // Not in vue/essential; kept as `warn` so `v-html` stays visible without blocking.
      'vue/no-v-html': 'warn',
      // The ui/ folder uses intentional single-word shadcn-style names (Button, Card...).
      'vue/multi-word-component-names': 'off',
      // A deliberate `draft` editing pattern (18 sites) — surface it, don't block.
      'vue/no-mutating-props': 'warn',
    },
  },

  // 6b. Icons come only from the DS v3 set (@/components/icons); lucide was removed
  //     in MR !41. shadcn-vue has no "custom icon set" option in components.json and
  //     writes lucide imports into every component it adds — this rule is the guard.
  {
    files: ['apps/web/**/*.ts', 'apps/web/**/*.vue'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [LUCIDE_RESTRICTED_PATTERN],
        },
      ],
    },
  },

  // 6b-ee. Open-Core boundary (Web): CE apps/web/src/ must never import proprietary ee/.
  //        Repeats LUCIDE_RESTRICTED_PATTERN so flat-config rule replacement preserves it.
  {
    files: ['apps/web/src/**/*.ts', 'apps/web/src/**/*.vue'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [LUCIDE_RESTRICTED_PATTERN, EE_BOUNDARY_IMPORT_PATTERN],
        },
      ],
      'no-restricted-syntax': ['error', EE_DYNAMIC_IMPORT_SYNTAX],
    },
  },

  // 6c-ee. Open-Core boundary (API): CE apps/api/src/ must never statically (or dynamically)
  //        import proprietary apps/api/ee/ — only apps/api/src/edition/loader.ts is allowed.
  {
    files: ['apps/api/src/**/*.ts', 'apps/api/src/**/*.js', 'apps/api/src/**/*.mjs'],
    ignores: ['apps/api/src/edition/loader.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [EE_BOUNDARY_IMPORT_PATTERN],
        },
      ],
      'no-restricted-syntax': ['error', EE_DYNAMIC_IMPORT_SYNTAX],
    },
  },

  // 6c. Защита от случайного обхода RLS через bypassQuery / bypassConnect.
  //     Обход RLS разрешён только в явно перечисленных системных, до-авторизационных
  //     и кросс-аккаунтных фоновых модулях (см. docs/agent/security.md).
  //     Includes EE_BOUNDARY_* so flat-config replacement keeps the CE/EE boundary active.
  {
    files: ['apps/api/src/**/*.ts'],
    ignores: [
      'apps/api/src/**/*.test.ts',
      'apps/api/src/__tests__/**',
      'apps/api/test/**',
      'apps/api/src/db.ts',
      'apps/api/src/edition/loader.ts',
      // До-авторизационные и меж-аккаунтные системные модули (явный allowlist):
      'apps/api/src/auth/routes.ts',
      'apps/api/src/auth/session-admin.ts',
      'apps/api/src/auth/sessions.ts',
      'apps/api/src/auth/two-factor.ts',
      'apps/api/src/calendar/oauth.ts',
      'apps/api/src/calendar/snapshot-store.ts',
      'apps/api/src/changelog/startup.ts',
      'apps/api/src/channels/bots/files.ts',
      'apps/api/src/channels/bots/store.ts',
      'apps/api/src/crm/lifecycle.ts',
      'apps/api/src/email/graph-send.ts',
      'apps/api/src/email/imap-accounts.ts',
      'apps/api/src/email/imap-ingest.ts',
      'apps/api/src/email/imap-message.ts',
      'apps/api/src/email/imap-sent.ts',
      'apps/api/src/email/mail-oauth.ts',
      'apps/api/src/email/owner-timezone.ts',
      'apps/api/src/email/personal-auto-reply.ts',
      'apps/api/src/email/rules.ts',
      'apps/api/src/files/gc.ts',
      'apps/api/src/git/events.ts',
      'apps/api/src/helpdesk/escalation.ts',
      'apps/api/src/helpdesk/sla-attention.ts',
      'apps/api/src/mcp/auth.ts',
      'apps/api/src/mcp/key-expiry-notify.ts',
      'apps/api/src/notification-digest.ts',
      'apps/api/src/planners/model.ts',
      'apps/api/src/primary-account.ts',
      'apps/api/src/report-subscriptions.ts',
      'apps/api/src/sections.ts',
      'apps/api/src/security/login-guard.ts',
      'apps/api/src/signup-requests.ts',
      'apps/api/src/user-profile.ts',
      'apps/api/src/webhooks/deliveries.ts',
      'apps/api/src/worker.ts',
      'apps/api/src/workflows/triggers.ts',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [RLS_BYPASS_IMPORT_PATTERN, EE_BOUNDARY_IMPORT_PATTERN],
        },
      ],
      'no-restricted-syntax': ['error', ...RLS_BYPASS_SYNTAX, EE_DYNAMIC_IMPORT_SYNTAX],
    },
  },

  // 6c-loader. Keep RLS bypass protection active on apps/api/src/edition/loader.ts
  //            while exempting it from the CE/EE boundary guard.
  {
    files: ['apps/api/src/edition/loader.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [RLS_BYPASS_IMPORT_PATTERN],
        },
      ],
      'no-restricted-syntax': ['error', ...RLS_BYPASS_SYNTAX],
    },
  },

  // 7. Vue accessibility — advisory (warnings only, never blocks a build).
  {
    files: ['apps/web/**/*.vue'],
    plugins: { 'vuejs-accessibility': pluginVueA11y },
    rules: {
      'vuejs-accessibility/click-events-have-key-events': 'warn',
      'vuejs-accessibility/no-static-element-interactions': 'warn',
      'vuejs-accessibility/interactive-supports-focus': 'warn',
      'vuejs-accessibility/alt-text': 'warn',
    },
  },

  // 8. Type-aware rules — only for files actually covered by a tsconfig.
  //    (apps/web/e2e/** and packages/db/** are intentionally excluded.)
  {
    files: ['apps/api/src/**/*.ts', 'packages/shared/src/**/*.ts', 'apps/web/src/**/*.ts'],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
      // `arguments: false` allows async Express handlers (189 of them) while still
      // catching async funcs used as event props, in conditionals, spreads, etc.
      '@typescript-eslint/no-misused-promises': [
        'error',
        { checksVoidReturn: { arguments: false } },
      ],
    },
  },

  // 9. no-console policy.
  {
    files: ['apps/api/src/**/*.ts', 'apps/web/e2e/**/*.ts'],
    rules: {
      'no-console': ['warn', { allow: ['warn', 'error'] }],
    },
  },
  {
    // packages/db are CLI/seed scripts — console output is their purpose.
    files: ['packages/db/**'],
    rules: {
      'no-console': 'off',
    },
  },

  // 10. Plain Node scripts (packages/db *.mjs and any loose JS): Node globals,
  //     and keep unused-vars advisory to match the soft-start posture.
  {
    files: ['**/*.mjs', '**/*.cjs', '**/*.js'],
    languageOptions: {
      globals: { ...globals.node },
      sourceType: 'module',
    },
    rules: {
      'no-unused-vars': [
        'warn',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' },
      ],
    },
  },

  // 11. Flag stale eslint-disable directives (all current ones are intentional).
  {
    linterOptions: {
      reportUnusedDisableDirectives: 'warn',
    },
  },
);
