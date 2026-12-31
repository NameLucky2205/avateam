import type { InjectionKey } from 'vue';

/**
 * Registers caller-supplied <DialogDescription> instances inside <DialogContent>
 * or <SheetContent> so the container suppresses its sr-only fallback description
 * and never emits duplicate Reka UI description IDs.
 */
export const DIALOG_DESCRIPTION_REGISTER_KEY: InjectionKey<() => () => void> = Symbol(
  'dialog-description-register',
);
