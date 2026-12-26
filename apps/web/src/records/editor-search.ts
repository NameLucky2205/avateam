// Поиск и замена по документу.
//
// Готового бесплатного расширения для Tiptap 3 нет: официальное — платное, а
// общинное собрано под вторую версию. Берём поиск от самих авторов ProseMirror
// (prosemirror-search) и оборачиваем его в расширение — зависимости у него те
// же, что уже стоят в проекте, дублей не появится.

import { Extension } from '@tiptap/core';
import {
  search, SearchQuery, setSearchState, findNext, findPrev, replaceNext, replaceAll,
} from 'prosemirror-search';

export interface SearchArgs {
  search: string;
  replace?: string;
  caseSensitive?: boolean;
}

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    editorSearch: {
      setSearchQuery: (args: SearchArgs) => ReturnType;
      findNext: () => ReturnType;
      findPrev: () => ReturnType;
      replaceNext: () => ReturnType;
      replaceAll: () => ReturnType;
    };
  }
}

export const SearchReplace = Extension.create({
  name: 'editorSearch',

  addProseMirrorPlugins() {
    return [search()];
  },

  addCommands() {
    return {
      setSearchQuery: (args: SearchArgs) => ({ tr, dispatch }) => {
        dispatch?.(setSearchState(tr, new SearchQuery({
          search: args.search,
          replace: args.replace ?? '',
          caseSensitive: args.caseSensitive === true,
        })));
        return true;
      },
      findNext: () => ({ state, dispatch }) => findNext(state, dispatch),
      findPrev: () => ({ state, dispatch }) => findPrev(state, dispatch),
      replaceNext: () => ({ state, dispatch }) => replaceNext(state, dispatch),
      replaceAll: () => ({ state, dispatch }) => replaceAll(state, dispatch),
    };
  },
});
