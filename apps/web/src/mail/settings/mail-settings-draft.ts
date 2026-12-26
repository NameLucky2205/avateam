// Тип локального редактируемого черновика настроек диалога и хелперы конвертации.
// Черновик = MailSettingsInput (всё, кроме read-only email). Диалог держит reactive
// черновик; вкладки биндятся к его полям. На сохранение собираем MailSettingsInput.
import type { MailSettings, MailSettingsInput } from '../../api';

/** Редактируемый черновик настроек (без read-only email). */
export type MailSettingsDraft = MailSettingsInput;

/** Снимок настроек → черновик (копия без email), для инициализации диалога. */
export function toDraft(s: Readonly<MailSettings>): MailSettingsDraft {
  return {
    displayName: s.displayName,
    signature: s.signature,
    density: s.density,
    readingPane: s.readingPane,
    threadView: s.threadView,
    markReadOnOpen: s.markReadOnOpen,
    defaultSort: s.defaultSort,
    previewLines: s.previewLines,
    undoSendSeconds: s.undoSendSeconds,
    quoteOnReply: s.quoteOnReply,
    sendShortcut: s.sendShortcut,
    requestReadReceipt: s.requestReadReceipt,
    autoReplyEnabled: s.autoReplyEnabled,
    autoReplyFrom: s.autoReplyFrom,
    autoReplyTo: s.autoReplyTo,
    autoReplySubject: s.autoReplySubject,
    autoReplyText: s.autoReplyText,
    notifyNewMail: s.notifyNewMail,
    onlyConversations: false,
    defaultBrand: s.defaultBrand ?? null,
  };
}

/** Черновик → тело сохранения (нормализуем строки/числа). */
export function toInput(d: Readonly<MailSettingsDraft>): MailSettingsInput {
  return {
    displayName: d.displayName.trim(),
    signature: d.signature,
    density: d.density,
    readingPane: d.readingPane,
    threadView: d.threadView,
    markReadOnOpen: d.markReadOnOpen,
    defaultSort: d.defaultSort,
    previewLines: d.previewLines,
    undoSendSeconds: d.undoSendSeconds,
    quoteOnReply: d.quoteOnReply,
    sendShortcut: d.sendShortcut,
    requestReadReceipt: d.requestReadReceipt,
    autoReplyEnabled: d.autoReplyEnabled,
    // Период автоответа имеет смысл только при включённом автоответе.
    autoReplyFrom: d.autoReplyEnabled ? (d.autoReplyFrom || null) : null,
    autoReplyTo: d.autoReplyEnabled ? (d.autoReplyTo || null) : null,
    autoReplySubject: d.autoReplySubject.trim(),
    autoReplyText: d.autoReplyText,
    notifyNewMail: d.notifyNewMail,
    onlyConversations: false,
    defaultBrand: d.defaultBrand,
  };
}
