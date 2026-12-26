// Памятка по инструментам в MCP `initialize` (поле instructions) — рядом с
// правилами оформления записей (agent-rules.ts), но не вместо них: правила
// администратор правит под аккаунт, а памятка описывает поведение сервера и
// меняется вместе с кодом.
//
// Разделы уходят только ключу, которому соответствующие инструменты разрешены:
// остальным они — лишние токены в контексте и подсказка о том, чего ключ не может.

import { i18n, t } from '@avateam/shared';
import { keyAllowsTool, MAIL_KEY_TOOLS } from './key-policy.js';

export const MAIL_GUIDE = i18n(`ПОЧТА (личная почта владельца ключа).
• Начни с mail_list_mailboxes и mail_list_folders: id ящиков, папки, полки и счётчики.
• Изменения — mail_update_messages и mail_apply_rule — сначала с dry_run (по умолчанию true): покажи
  человеку, сколько писем и какие затронет; dry_run=false — после согласия. Предел max_affected (до 1000).
• Удаление — только в корзину. Письма в «Исходящих» не трогаются.
• Ящики сотрудников (mirrorId) — только чтение и только у администратора; каждый просмотр — в журнале.
• Чтобы разобранное не возвращалось — правило: mail_create_rule (условие + полка/папка/прочитано),
  затем mail_apply_rule для накопившегося.`);

export const BUG_REPORTING_GUIDE = i18n(`ЗАВЕДЕНИЕ БАГОВ И РАЗБОР (create_record, triage_record, link_records, attach_file).
• Перед созданием нового бага сначала проверь дубли через search_records (и при необходимости list_bug_reports);
  если такой баг уже есть — дополни существующую карточку через add_comment и свяжи через link_records (kind="duplicate").
• Обязательные поля бага: где (компонент/страница), шаги воспроизведения (data.steps / «Шаги»),
  фактический результат (data.actual / «Фактически»), ожидаемый результат (data.expected / «Ожидаемый результат»),
  влияние (data.impact), доказательство — лог/скрин через attach_file/тест (data.evidence / «Улики»),
  критерий готовности (data.acceptance).
• Сервер отклоняет создание бага в create_record, если не указаны шаги воспроизведения и ожидаемый результат.
• Единая шкала приоритетов P0–P3 (data.priority):
  P0 (priority=1) — простой/потеря данных/безопасность/блокер;
  P1 (priority=1) — сломан ключевой сценарий без обхода;
  P2 (priority=2) — есть обходной путь или заметный дефект;
  P3 (priority=3) — косметика и мелкие дефекты UX.`);

export const DEV_SPRINT_SAFETY_GUIDE = i18n(`БЭКЛОГ, СПРИНТЫ, ПУТЬ КОДА И БЕЗОПАСНЫЕ ПОВТОРЫ.
• Перед закрытием задачи сверь путь кода через get_task_code_path (поле onProd — доехал ли код до прода).
• Массовые и необратимые действия (bulk_set_estimate, close_sprint) по умолчанию идут с dry_run=true:
  сначала покажи предпросмотр человеку, затем повтори с dry_run=false. set_status, triage_record,
  sprint_assign и sprint_remove также поддерживают dry_run=true для проверки без изменений.
• На мутирующие вызовы передавай idempotencyKey (или заголовок Idempotency-Key): повтор с тем же
  ключом и аргументами вернёт прежний ответ без создания дубля (TTL 24ч).`);

const DEV_GUIDE_TOOLS = [
  'bulk_set_estimate',
  'close_sprint',
  'create_sprint',
  'sprint_assign',
  'start_sprint',
  'get_task_code_path',
  'get_project_code_path',
] as const;

/** Памятка для ключа с этим списком инструментов (null — старый ключ без списка); пусто — нечего сказать. */
export function toolGuide(allowedTools: readonly string[] | null): string {
  const sections: string[] = [];
  if (keyAllowsTool(allowedTools, 'create_record')) {
    sections.push(t(BUG_REPORTING_GUIDE));
  }
  if (DEV_GUIDE_TOOLS.some((name) => keyAllowsTool(allowedTools, name))) {
    sections.push(t(DEV_SPRINT_SAFETY_GUIDE));
  }
  if ([...MAIL_KEY_TOOLS].some((name) => keyAllowsTool(allowedTools, name))) {
    sections.push(t(MAIL_GUIDE));
  }
  return sections.join('\n\n');
}
