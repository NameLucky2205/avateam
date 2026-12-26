import { openConfirmDialog } from './confirm-dialog';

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

const DESTRUCTIVE_TITLE_RE = /^(удалить|поставить .* на удаление|убрать|списать|завершить все|выйти на всех|отключить|выключить|закрыть как спам|отвязать|вернуть правила)/i;

export function actionHelpText(help: ActionHelp): string {
  return `Что произойдёт: ${help.effect}\nЗатронет: ${help.scope}\nКак отменить: ${help.undo}`;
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
    confirmLabel: options?.confirmLabel ?? (destructive ? 'Подтвердить' : 'Продолжить'),
    cancelLabel: options?.cancelLabel ?? 'Отмена',
    destructive,
  });
}

export const RECORD_DELETE_HELP: ActionHelp = {
  effect: 'Записи исчезнут из рабочих списков и досок и попадут в Корзину.',
  scope: 'Только выбранные записи. Подзадачи не удаляются вместе с родителем.',
  undo: 'Восстановите записи в разделе «Корзина» в течение 30 дней.',
};

export const CLOSE_WITH_DEBT_HELP: ActionHelp = {
  effect: 'Карточка перейдёт на завершающий этап и уйдёт из рабочих списков; неоплаченные счета останутся в «Счетах» и в долгах клиента.',
  scope: 'Только эта сделка или договор. Счета и оплаты 1С не меняются.',
  undo: 'Верните прежний этап в карточке.',
};

export const TEAM_FEED_HELP: ActionHelp = {
  effect: 'Письма этого ящика, привязанные к контактам, появятся в карточке контрагента у всех, кому видна карточка: тема, участники, текст и вложения.',
  scope: 'Только переписка с контактами из справочника. Остальные письма ящика, черновики и корзина остаются личными. Смена отметки записывается в журнал доступа к почте.',
  undo: 'Снимите отметку — письма ящика сразу исчезнут из общей ленты.',
};
