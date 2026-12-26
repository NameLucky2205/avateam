// Состав панели инструментов редактора-страницы.
//
// Вынесено из компонента: набор кнопок — это описание, а не поведение, и его
// удобно менять и проверять отдельно от разметки. Порядок групп повторяет
// привычный по текстовым редакторам: отмена → тип блока → начертание → цвет →
// выравнивание → списки → вставка.

import { i18n } from '@/i18n';

export type ToolbarAction =
  | 'undo' | 'redo'
  | 'paragraph' | 'h1' | 'h2' | 'h3'
  | 'bold' | 'italic' | 'underline' | 'strike' | 'code'
  | 'alignLeft' | 'alignCenter' | 'alignRight'
  | 'bulletList' | 'orderedList' | 'taskList'
  | 'quote' | 'codeBlock' | 'link' | 'table' | 'image' | 'divider';

export interface ToolbarItem {
  action: ToolbarAction;
  title: string;
  /** Название узла или метки Tiptap для подсветки нажатого состояния. */
  active?: string;
  activeAttrs?: Record<string, unknown>;
  hotkey?: string;
}

/** Группы кнопок; между группами рисуется разделитель. */
export const TOOLBAR_GROUPS: ReadonlyArray<readonly ToolbarItem[]> = [
  [
    { action: 'undo', title: i18n('Отменить'), hotkey: '⌘Z' },
    { action: 'redo', title: i18n('Вернуть'), hotkey: '⇧⌘Z' },
  ],
  [
    { action: 'h1', title: i18n('Заголовок'), active: 'heading', activeAttrs: { level: 1 } },
    { action: 'h2', title: i18n('Подзаголовок'), active: 'heading', activeAttrs: { level: 2 } },
    { action: 'h3', title: i18n('Малый заголовок'), active: 'heading', activeAttrs: { level: 3 } },
  ],
  [
    { action: 'bold', title: i18n('Жирный'), active: 'bold', hotkey: '⌘B' },
    { action: 'italic', title: i18n('Курсив'), active: 'italic', hotkey: '⌘I' },
    { action: 'underline', title: i18n('Подчёркнутый'), active: 'underline', hotkey: '⌘U' },
    { action: 'strike', title: i18n('Зачёркнутый'), active: 'strike' },
    { action: 'code', title: i18n('Моноширинный'), active: 'code' },
  ],
  [
    { action: 'alignLeft', title: i18n('По левому краю'), active: 'left' },
    { action: 'alignCenter', title: i18n('По центру'), active: 'center' },
    { action: 'alignRight', title: i18n('По правому краю'), active: 'right' },
  ],
  [
    { action: 'bulletList', title: i18n('Список'), active: 'bulletList' },
    { action: 'orderedList', title: i18n('Нумерованный список'), active: 'orderedList' },
    { action: 'taskList', title: i18n('Чек-лист'), active: 'taskList' },
  ],
  [
    { action: 'quote', title: i18n('Цитата'), active: 'blockquote' },
    { action: 'codeBlock', title: i18n('Блок кода'), active: 'codeBlock' },
    { action: 'link', title: i18n('Ссылка'), active: 'link' },
    { action: 'table', title: i18n('Таблица'), active: 'table' },
    { action: 'image', title: i18n('Картинка'), active: 'image' },
    { action: 'divider', title: i18n('Разделитель') },
  ],
];

/** Цвета текста: тёмные, читаемые на белом и в тёмной теме. */
export const TEXT_COLORS: ReadonlyArray<{ value: string; title: string }> = [
  { value: '', title: i18n('Обычный') },
  { value: '#dc2626', title: i18n('Красный') },
  { value: '#ea580c', title: i18n('Оранжевый') },
  { value: '#16a34a', title: i18n('Зелёный') },
  { value: '#2563eb', title: i18n('Синий') },
  { value: '#7c3aed', title: i18n('Фиолетовый') },
  { value: '#64748b', title: i18n('Серый') },
];

/** Цвета выделения маркером: светлые, текст поверх остаётся читаемым. */
export const HIGHLIGHT_COLORS: ReadonlyArray<{ value: string; title: string }> = [
  { value: '', title: i18n('Убрать') },
  { value: '#fef08a', title: i18n('Жёлтый') },
  { value: '#bbf7d0', title: i18n('Зелёный') },
  { value: '#bfdbfe', title: i18n('Голубой') },
  { value: '#fecaca', title: i18n('Розовый') },
  { value: '#e9d5ff', title: i18n('Сиреневый') },
];
