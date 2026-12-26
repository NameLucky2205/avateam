// Опции выбора для вкладок настроек почты (общие константы). Держим вне .vue ради
// когезии и переиспользования. Типизировано под контракт api (без any).
import type {
  MailDensity, MailReadingPane, MailSendShortcut, MailSortPref,
} from '../../api';
import { i18n } from '@/i18n';

export const DENSITY_OPTIONS: ReadonlyArray<{ value: MailDensity; label: string }> = [
  { value: 'comfortable', label: i18n('Обычная') },
  { value: 'compact', label: i18n('Компактная') },
];

export const READING_PANE_OPTIONS: ReadonlyArray<{ value: MailReadingPane; label: string }> = [
  { value: 'right', label: i18n('Справа') },
  { value: 'bottom', label: i18n('Снизу') },
  { value: 'off', label: i18n('Выключена') },
];

export const SORT_OPTIONS: ReadonlyArray<{ value: MailSortPref; label: string }> = [
  { value: 'date_desc', label: i18n('Сначала новые') },
  { value: 'date_asc', label: i18n('Сначала старые') },
  { value: 'sender', label: i18n('По отправителю') },
  { value: 'subject', label: i18n('По теме') },
  { value: 'unread_first', label: i18n('Сначала непрочитанные') },
];

export const SEND_SHORTCUT_OPTIONS: ReadonlyArray<{ value: MailSendShortcut; label: string }> = [
  { value: 'enter', label: 'Enter' },
  { value: 'mod_enter', label: 'Cmd/Ctrl+Enter' },
  { value: 'none', label: i18n('Выключена') },
];

export const UNDO_SEND_OPTIONS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 0, label: i18n('Выкл') },
  { value: 5, label: i18n('5 сек') },
  { value: 10, label: i18n('10 сек') },
  { value: 20, label: i18n('20 сек') },
  { value: 30, label: i18n('30 сек') },
];

export const PREVIEW_LINES_OPTIONS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 1, label: '1' },
  { value: 2, label: '2' },
  { value: 3, label: '3' },
];

/** Минимально допустимое и максимальное число строк превью. */
export const PREVIEW_LINES_MIN = 1;
export const PREVIEW_LINES_MAX = 3;
