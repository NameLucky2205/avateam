/**
 * «Следующий шаг» по письму (GitLab #177): задача с исполнителем и сроком в
 * два-три действия и отметка «ждёт» у переписки, пока задача открыта.
 */
import type { MailConvertInput, MailMessageDetail, MailNextStep } from '../api';
import { counterpartOf } from './convert-mail';
import { t, intlLocale } from '@/i18n';

/** Завтра в виде YYYY-MM-DD по местному времени — срок по умолчанию. */
export function tomorrowInput(now: Date = new Date()): string {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Письмо, из которого заводим шаг: последнее входящее, иначе последнее в ветке. */
export function nextStepBase<T extends { direction: 'in' | 'out' }>(messages: readonly T[]): T | null {
  return [...messages].reverse().find((m) => m.direction === 'in') ?? messages[messages.length - 1] ?? null;
}

export interface NextStepForm { title: string; dueDate: string; assigneeId: number | null }

/** Почему шаг нельзя сохранить; null — можно. */
export function nextStepError(form: NextStepForm): string | null {
  if (!form.title.trim()) return t('Напишите, что нужно сделать');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.dueDate)) return t('Укажите срок');
  if (form.assigneeId == null) return t('Выберите исполнителя');
  return null;
}

/** Тело запроса: задача со сроком на 18:00 выбранного дня и собеседником письма. */
export function nextStepBody(message: MailMessageDetail, form: NextStepForm, ownEmails: readonly string[]): MailConvertInput {
  const party = counterpartOf(message, [...ownEmails, message.mailboxEmail ?? ''].filter(Boolean));
  const [y, m, d] = form.dueDate.split('-').map(Number);
  return {
    target: 'task', title: form.title.trim(), nextStep: true,
    withContact: party != null, contactName: party?.name ?? '', contactEmail: party?.email ?? '',
    companyName: null, copyAttachments: false,
    assigneeIds: form.assigneeId == null ? [] : [form.assigneeId],
    dueAt: new Date(y!, m! - 1, d!, 18, 0, 0, 0).toISOString(),
  };
}

/** «ждёт: Отправить КП · Анна · до 27.11.2026». Год — всегда. */
export function nextStepLabel(step: Pick<MailNextStep, 'title' | 'dueAt' | 'assigneeName'>): string {
  const due = step.dueAt ? new Date(step.dueAt) : null;
  const date = due && !Number.isNaN(due.getTime())
    ? t('до {v0}', { v0: due.toLocaleDateString(intlLocale(), { day: '2-digit', month: '2-digit', year: 'numeric' }) }) : t('без срока');
  return [t('ждёт: ') + (step.title || t('задача')), step.assigneeName, date].filter(Boolean).join(' · ');
}

/** Шаг просрочен — отметка красная. */
export function nextStepOverdue(step: Pick<MailNextStep, 'dueAt'>, now: Date = new Date()): boolean {
  return step.dueAt != null && new Date(step.dueAt).getTime() < now.getTime();
}
