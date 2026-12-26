import type { Component } from 'vue';

export type EditionComponentLoader = () => Promise<Component | { readonly default: Component }>;
export type EditionComponentRegistry = Readonly<Record<string, EditionComponentLoader>>;

/**
 * Empty async component registry used in Community Edition builds.
 * Enterprise builds supply their own async component registry via the @edition alias.
 */
export const communityComponentRegistry: EditionComponentRegistry = Object.freeze({});
export const editionComponentRegistry: EditionComponentRegistry = communityComponentRegistry;
