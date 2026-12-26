import { openConfirmDialog } from './confirm-dialog';
import { i18n, t } from '@/i18n';

/** Три ответа до действия: результат, затронутые данные и способ отмены. */
export interface ActionHelp {
  effect: string;
  scope: string;
  undo: string;
}

export interface ConfirmActionOptions {
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
}

// i18n-ignore: destructive verb matcher across RU + EN confirm titles
const DESTRUCTIVE_TITLE_RE = /^(удалить|поставить .* на удаление|убрать|списать|завершить все|выйти на всех|отключить|выключить|закрыть как спам|отвязать|вернуть правила|delete|mark .* for deletion|remove|write off|terminate all|sign out all|disconnect|disable|close as spam|unlink|reset rules)/i;

export function actionHelpText(help: ActionHelp): string {
  return t('Что произойдёт: {v0}\nЗатронет: {v1}\nКак отменить: {v2}', {
    v0: t(help.effect),
    v1: t(help.scope),
    v2: t(help.undo),
  });
}

export function confirmAction(
  title: string,
  help: ActionHelp,
  options?: ConfirmActionOptions,
): Promise<boolean> {
  const destructive = options?.destructive ?? DESTRUCTIVE_TITLE_RE.test(title.trim());
  return openConfirmDialog({
    title,
    message: actionHelpText(help),
    confirmLabel: options?.confirmLabel ?? (destructive ? t('Подтвердить') : t('Продолжить')),
    cancelLabel: options?.cancelLabel ?? t('Отмена'),
    destructive,
  });
}

export const RECORD_DELETE_HELP: ActionHelp = {
  effect: i18n('Записи исчезнут из рабочих списков и досок и попадут в Корзину.'),
  scope: i18n('Только выбранные записи. Подзадачи не удаляются вместе с родителем.'),
  undo: i18n('Восстановите записи в разделе «Корзина» в течение 30 дней.'),
};

export const CLOSE_WITH_DEBT_HELP: ActionHelp = {
  effect: i18n('Карточка перейдёт на завершающий этап и уйдёт из рабочих списков; неоплаченные счета останутся в «Счетах» и в долгах клиента.'),
  scope: i18n('Только эта сделка или договор. Счета и оплаты 1С не меняются.'),
  undo: i18n('Верните прежний этап в карточке.'),
};

export const TEAM_FEED_HELP: ActionHelp = {
  effect: i18n('Письма этого ящика, привязанные к контактам, появятся в карточке контрагента у всех, кому видна карточка: тема, участники, текст и вложения.'),
  scope: i18n('Только переписка с контактами из справочника. Остальные письма ящика, черновики и корзина остаются личными. Смена отметки записывается в журнал доступа к почте.'),
  undo: i18n('Снимите отметку — письма ящика сразу исчезнут из общей ленты.'),
};
