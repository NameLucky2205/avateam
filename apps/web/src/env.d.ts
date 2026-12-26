/// <reference types="vite/client" />

declare module '*.vue' {
  import type { DefineComponent } from 'vue';
  const component: DefineComponent<{}, {}, any>;
  export default component;
}

/** Версия выпуска, подставляется Vite из корневого package.json. */
declare const __APP_VERSION__: string;
