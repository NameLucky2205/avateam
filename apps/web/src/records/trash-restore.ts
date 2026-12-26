import { t } from '@/i18n';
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
  const title = rec.title?.trim() || t('Без названия');
  const kind = rec.objectTypeName?.trim();
  return {
    message: t('Восстановлено'),
    description: kind
      ? t('{v0} «{v1}» снова на своём месте; в ленте записи видно, кто вернул её из Корзины', { v0: kind, v1: title })
      : t('«{v0}» снова на своём месте; в ленте записи видно, кто вернул её из Корзины', { v0: title }),
  };
}
