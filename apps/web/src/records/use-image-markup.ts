import { defineAsyncComponent, onBeforeUnmount, shallowRef } from 'vue';
import { isEditableImage } from './image-markup';

export const ImageMarkupDialog = defineAsyncComponent(() => import('./ImageMarkupDialog.vue'));
export type MarkupMode = 'upload' | 'report' | 'stored';

export function useImageMarkup() {
  const markup = shallowRef<{ file: File; mode: MarkupMode } | null>(null);
  let resolve: ((value: File | null) => void) | null = null;
  let disposed = false;

  function finishMarkup(result: File | null = null): void {
    markup.value = null;
    resolve?.(result);
    resolve = null;
  }
  onBeforeUnmount(() => {
    disposed = true;
    finishMarkup();
  });

  function prepareFile(file: File, mode: MarkupMode = 'upload'): Promise<File | null> {
    if (disposed || markup.value) return Promise.resolve(null);
    if (!isEditableImage(file)) return Promise.resolve(mode === 'upload' ? file : null);
    return new Promise(done => {
      resolve = done;
      markup.value = { file, mode };
    });
  }
  return { markup, finishMarkup, prepareFile };
}
