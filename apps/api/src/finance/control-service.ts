import { accountingReaderFor, onecReaderFor } from '../integrations/onec-documents.js';
import { controlReport } from './control-report.js';

type Report = Awaited<ReturnType<typeof controlReport>>;
const pending = new Map<string, Promise<Report>>();
const recent = new Map<string, { at: number; ids: Set<string> }>();

/**
 * Два окна с одним месяцем не запускают два обхода 1С одновременно.
 * Между чтениями остаются только отпечатки проверок для валидации записи.
 * Права пользователя и сохранённые результаты подмешиваются отдельно.
 */
export async function inspectMonth(account: number, month: string, today: string): Promise<Report> {
  const key = `${account}/${month}/${today}`;
  const running = pending.get(key);
  if (running) return running;
  const accounting = accountingReaderFor(account);
  let unf;
  try { unf = onecReaderFor(account); }
  catch { unf = null; } // Отчёт явно отмечает недоступную сверку с УНФ.
  const read = controlReport(accounting, unf, month, today);
  pending.set(key, read);
  try {
    const report = await read;
    recent.delete(key);
    if (recent.size >= 12) recent.delete(recent.keys().next().value!);
    recent.set(key, { at: Date.now(), ids: new Set(report.findings.map(item => item.id)) });
    return report;
  } finally { pending.delete(key); }
}

/** После перезапуска, смены дня или истечения срока перепроверяем результат по данным 1С. */
export async function findingExists(account: number, month: string, today: string, id: string) {
  const key = `${account}/${month}/${today}`;
  const entry = recent.get(key);
  if (entry && Date.now() - entry.at < 5 * 60_000) return entry.ids.has(id);
  const report = await inspectMonth(account, month, today);
  return report.findings.some(item => item.id === id);
}
