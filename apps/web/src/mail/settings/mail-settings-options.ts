// Опции выбора для вкладок настроек почты (общие константы). Держим вне .vue ради
// когезии и переиспользования. Типизировано под контракт api (без any).
import type {
  MailDensity, MailReadingPane, MailSendShortcut, MailSortPref,
} from '../../api';

export const DENSITY_OPTIONS: ReadonlyArray<{ value: MailDensity; label: string }> = [
  { value: 'comfortable', label: 'Обычная' },
  { value: 'compact', label: 'Компактная' },
];

export const READING_PANE_OPTIONS: ReadonlyArray<{ value: MailReadingPane; label: string }> = [
  { value: 'right', label: 'Справа' },
  { value: 'bottom', label: 'Снизу' },
  { value: 'off', label: 'Выключена' },
];

export const SORT_OPTIONS: ReadonlyArray<{ value: MailSortPref; label: string }> = [
  { value: 'date_desc', label: 'Сначала новые' },
  { value: 'date_asc', label: 'Сначала старые' },
  { value: 'sender', label: 'По отправителю' },
  { value: 'subject', label: 'По теме' },
  { value: 'unread_first', label: 'Сначала непрочитанные' },
];

export const SEND_SHORTCUT_OPTIONS: ReadonlyArray<{ value: MailSendShortcut; label: string }> = [
  { value: 'enter', label: 'Enter' },
  { value: 'mod_enter', label: 'Cmd/Ctrl+Enter' },
  { value: 'none', label: 'Выключена' },
];

export const UNDO_SEND_OPTIONS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 0, label: 'Выкл' },
  { value: 5, label: '5 сек' },
  { value: 10, label: '10 сек' },
  { value: 20, label: '20 сек' },
  { value: 30, label: '30 сек' },
];

export const PREVIEW_LINES_OPTIONS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 1, label: '1' },
  { value: 2, label: '2' },
  { value: 3, label: '3' },
];

/** Минимально допустимое и максимальное число строк превью. */
export const PREVIEW_LINES_MIN = 1;
export const PREVIEW_LINES_MAX = 3;
