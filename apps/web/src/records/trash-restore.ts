/**
 * Тост после возврата из Корзины.
 *
 * Тост был, но говорил «…восстановлена» про любую запись и исчезал без
 * следа: QA его не заметил и не нашёл, куда запись вернулась (GitLab #105).
 * Теперь заголовок «Восстановлено», в описании — что и что делать дальше,
 * и кнопка «Открыть» ведёт прямо в запись. Кто и когда вернул — пишет лента.
 */
export interface RestoreToast {
  message: string;
  description: string;
}

export function restoreToast(rec: { title: string | null; objectTypeName?: string | null }): RestoreToast {
  const title = rec.title?.trim() || 'Без названия';
  const kind = rec.objectTypeName?.trim();
  return {
    message: 'Восстановлено',
    description: `${kind ? `${kind} ` : ''}«${title}» снова на своём месте; в ленте записи видно, кто вернул её из Корзины`,
  };
}
