/// <reference types="vite/client" />

import type { Locale, t, tc, tp } from '@avateam/shared';

declare global {
  interface ImportMetaEnv {
    readonly VITE_DEFAULT_LOCALE?: string;
  }

  /** Версия выпуска, подставляется Vite из корневого package.json. */
  const __APP_VERSION__: string;
}

declare module 'vue' {
  interface ComponentCustomProperties {
    $t: typeof t;
    $tc: typeof tc;
    $tp: typeof tp;
    $locale: Locale;
  }
}

declare module '*.vue' {
  import type { DefineComponent } from 'vue';
  const component: DefineComponent<{}, {}, any>;
  export default component;
}
