// Состав панели инструментов редактора-страницы.
//
// Вынесено из компонента: набор кнопок — это описание, а не поведение, и его
// удобно менять и проверять отдельно от разметки. Порядок групп повторяет
// привычный по текстовым редакторам: отмена → тип блока → начертание → цвет →
// выравнивание → списки → вставка.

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
    { action: 'undo', title: 'Отменить', hotkey: '⌘Z' },
    { action: 'redo', title: 'Вернуть', hotkey: '⇧⌘Z' },
  ],
  [
    { action: 'h1', title: 'Заголовок', active: 'heading', activeAttrs: { level: 1 } },
    { action: 'h2', title: 'Подзаголовок', active: 'heading', activeAttrs: { level: 2 } },
    { action: 'h3', title: 'Малый заголовок', active: 'heading', activeAttrs: { level: 3 } },
  ],
  [
    { action: 'bold', title: 'Жирный', active: 'bold', hotkey: '⌘B' },
    { action: 'italic', title: 'Курсив', active: 'italic', hotkey: '⌘I' },
    { action: 'underline', title: 'Подчёркнутый', active: 'underline', hotkey: '⌘U' },
    { action: 'strike', title: 'Зачёркнутый', active: 'strike' },
    { action: 'code', title: 'Моноширинный', active: 'code' },
  ],
  [
    { action: 'alignLeft', title: 'По левому краю', active: 'left' },
    { action: 'alignCenter', title: 'По центру', active: 'center' },
    { action: 'alignRight', title: 'По правому краю', active: 'right' },
  ],
  [
    { action: 'bulletList', title: 'Список', active: 'bulletList' },
    { action: 'orderedList', title: 'Нумерованный список', active: 'orderedList' },
    { action: 'taskList', title: 'Чек-лист', active: 'taskList' },
  ],
  [
    { action: 'quote', title: 'Цитата', active: 'blockquote' },
    { action: 'codeBlock', title: 'Блок кода', active: 'codeBlock' },
    { action: 'link', title: 'Ссылка', active: 'link' },
    { action: 'table', title: 'Таблица', active: 'table' },
    { action: 'image', title: 'Картинка', active: 'image' },
    { action: 'divider', title: 'Разделитель' },
  ],
];

/** Цвета текста: тёмные, читаемые на белом и в тёмной теме. */
export const TEXT_COLORS: ReadonlyArray<{ value: string; title: string }> = [
  { value: '', title: 'Обычный' },
  { value: '#dc2626', title: 'Красный' },
  { value: '#ea580c', title: 'Оранжевый' },
  { value: '#16a34a', title: 'Зелёный' },
  { value: '#2563eb', title: 'Синий' },
  { value: '#7c3aed', title: 'Фиолетовый' },
  { value: '#64748b', title: 'Серый' },
];

/** Цвета выделения маркером: светлые, текст поверх остаётся читаемым. */
export const HIGHLIGHT_COLORS: ReadonlyArray<{ value: string; title: string }> = [
  { value: '', title: 'Убрать' },
  { value: '#fef08a', title: 'Жёлтый' },
  { value: '#bbf7d0', title: 'Зелёный' },
  { value: '#bfdbfe', title: 'Голубой' },
  { value: '#fecaca', title: 'Розовый' },
  { value: '#e9d5ff', title: 'Сиреневый' },
];
