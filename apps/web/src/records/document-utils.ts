// Утилиты модуля «Документы»: метаданные форматов, плейсхолдеры тела шаблона,
// безопасный показ HTML (экранирование) и скачивание содержимого как файла.
import { WORKFLOW_TEMPLATE_FIELDS } from '@avateam/shared';
import type { DocumentFormat } from '../api';
import { i18n, intlLocale } from '@/i18n';

// Подписи форматов для UI (бейджи/селекты).
export const FORMAT_LABELS: Record<DocumentFormat, string> = {
  text: i18n('Текст'),
  markdown: 'Markdown',
  html: 'HTML',
  docx: 'Word',
};
export const FORMAT_OPTIONS: { value: DocumentFormat; label: string }[] = [
  { value: 'text', label: i18n('Текст') },
  { value: 'markdown', label: 'Markdown' },
  { value: 'html', label: 'HTML' },
];

// Расширение файла при скачивании по формату. У Word-документа content — его
// текст, а не файл: если файла-вложения нет, честно отдаём текст (.txt), а не
// «.docx», который Word не откроет. Сам файл качают по attachmentId.
const FORMAT_EXT: Record<DocumentFormat, string> = {
  text: 'txt',
  markdown: 'md',
  html: 'html',
  docx: 'txt',
};

// MIME-тип для Blob при скачивании.
const FORMAT_MIME: Record<DocumentFormat, string> = {
  text: 'text/plain;charset=utf-8',
  markdown: 'text/markdown;charset=utf-8',
  html: 'text/html;charset=utf-8',
  docx: 'text/plain;charset=utf-8',
};

/** Имя файла при скачивании документа: расширение по формату, а не «.undefined». */
export function documentFileName(name: string, format: DocumentFormat): string {
  return `${safeFileName(name)}.${FORMAT_EXT[format] ?? 'txt'}`;
}

// Подсказка по доступным плейсхолдерам тела шаблона (показывается в конструкторе).
// value — текст вставки в курсор; label — короткое пояснение.
export const PLACEHOLDERS: { value: string; label: string }[] = [
  { value: '{{title}}', label: i18n('название записи') },
  { value: '{{id}}', label: i18n('ID записи') },
  { value: '{{status}}', label: i18n('статус (имя)') },
  { value: '{{statusKey}}', label: i18n('ключ статуса') },
  { value: '{{objectType}}', label: i18n('тип объекта') },
  { value: '{{createdAt}}', label: i18n('дата создания') },
  { value: '{{dueAt}}', label: i18n('срок') },
  { value: '{{startAt}}', label: i18n('старт') },
  { value: '{{data.amount}}', label: i18n('поле записи (data.<ключ>)') },
];

// Плейсхолдеры договора Word из «Документооборота» — сверх полей записи. Список
// общий с генератором (@avateam/shared): подсказка не обещает лишнего.
export const WORKFLOW_PLACEHOLDERS: { value: string; label: string }[] =
  WORKFLOW_TEMPLATE_FIELDS.map((field) => ({ value: `{{${field.key}}}`, label: field.label }));

/*
 * Что будет с пустым плейсхолдером. Подсказка обещала «неизвестные плейсхолдеры
 * станут пустыми», а так ведёт себя только документ из карточки записи. Договор
 * Word в «Документообороте» с пустым полем не формируется — для юридического
 * документа пропущенный реквизит опаснее отказа — и называет, что заполнить.
 */
export const EMPTY_PLACEHOLDER_HINT = i18n(
  'В документе из карточки записи пустой или неизвестный плейсхолдер останется пустым местом. Договор Word в «Документообороте» с таким плейсхолдером не сформируется: система перечислит поля, которые нужно заполнить, — реквизиты клиента в карточке контрагента, сумму и условия оплаты в окне сделки.',
);

/** Локальный формат даты/времени («ДД.ММ.ГГГГ, ЧЧ:ММ»); пустое при невалидном ISO. */
export function formatDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(intlLocale(), {
    day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit',
  });
}

/**
 * Экранирует HTML-спецсимволы — для безопасного показа произвольного содержимого
 * в <pre> без риска XSS (html-документы НЕ рендерим как разметку).
 */
export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Приводит имя документа к безопасному имени файла (без пути и спецсимволов). */
function safeFileName(name: string): string {
  const trimmed = name.trim() || 'document';
  return trimmed.replace(/[\\/:*?"<>|]+/g, '_').slice(0, 120);
}

/**
 * Скачивает содержимое документа как файл `<name>.<ext>` через Blob + временный <a>.
 * Расширение и MIME выбираются по формату. URL объекта освобождается после клика.
 */
export function downloadDocument(name: string, content: string, format: DocumentFormat): void {
  const blob = new Blob([content], { type: FORMAT_MIME[format] ?? FORMAT_MIME.text });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = documentFileName(name, format);
  document.body.appendChild(a);
  a.click();
  a.remove();
  // отдаём ресурс браузеру в следующем тике (после старта скачивания)
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
