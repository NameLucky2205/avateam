import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { pool, tx } from '../db.js';
import { recordVisibleTo, type Viewer } from '../records.js';
import type { ConvertInput, ConvertResult } from './convert.js';

type Receipt = Omit<ConvertResult, 'objectTypeKey' | 'title'>;
type Parties = Pick<ConvertResult, 'contactId' | 'companyId'>;
export type ConfirmConversion = (client: PoolClient, result: ConvertResult) => Promise<void>;

interface Command {
  acc: number;
  viewer: Viewer;
  messageId: number;
  input: ConvertInput;
  title: string;
}

async function replay(command: Command, receipt: Receipt): Promise<ConvertResult> {
  // Доступ к письму и создание уже проверены. Сохранённые номера не дают права
  // читать закрытую позже карточку или скрытый контакт.
  for (const id of [receipt.recordId, receipt.contactId, receipt.companyId]) {
    if (id != null && !await recordVisibleTo(id, command.viewer)) {
      throw Object.assign(new Error('Ранее созданная запись или её связи недоступны'), { status: 404 });
    }
  }
  const objectTypeKey = command.input.target === 'dev_task' ? 'task' : command.input.target;
  return { ...receipt, title: command.title, objectTypeKey };
}

/**
 * Контакты должны быть видны проверке связей createRecord до её транзакции.
 * Блокируем команду на время поиска/создания контактов и освобождаем клиент.
 * Карточку, файлы и подтверждение затем фиксирует одна транзакция. Из двух
 * параллельных созданий сохранится только то, которое первым записало результат.
 */
export async function runConversion(
  command: Command,
  prepare: (client: PoolClient) => Promise<Parties>,
  create: (parties: Parties, confirm: ConfirmConversion) => Promise<ConvertResult>,
): Promise<ConvertResult> {
  const { acc, viewer, messageId, input } = command;
  if (input.requestKey == null) return create(await tx(prepare), async () => {});

  // Ввод плоский, единственный массив содержит номера исполнителей. Порядок
  // полей JSON на клиенте не важен. Текст письма и данные формы не сохраняем.
  const hash = createHash('sha256').update(JSON.stringify(input, Object.keys(input).sort())).digest('hex');
  const params = [acc, viewer.userId, input.requestKey, messageId, hash];
  const where = 'account_id=$1 AND user_id=$2 AND request_key=$3 AND message_id=$4 AND fingerprint=$5';
  const read = `SELECT result FROM email_conversion_requests WHERE ${where}`;
  const prepared = await tx(async client => {
    await client.query(
      `INSERT INTO email_conversion_requests (account_id,user_id,request_key,message_id,fingerprint)
       VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`, params);
    const row = (await client.query<{ result: Receipt | null }>(read + ' FOR UPDATE', params)).rows[0];
    if (!row) {
      throw Object.assign(new Error('Ключ создания уже использован для другого письма или других данных'), { status: 409 });
    }
    if (row.result) return { result: row.result };
    return { parties: await prepare(client) };
  });
  if (prepared.result) return replay(command, prepared.result);

  try {
    return await create(prepared.parties, async (client, result) => {
      const { recordId, contactId, companyId, attachmentsCopied, created } = result;
      const receipt: Receipt = { recordId, contactId, companyId, attachmentsCopied, created };
      const updated = await client.query(
        `UPDATE email_conversion_requests SET result=$6::jsonb WHERE ${where} AND result IS NULL`,
        [...params, JSON.stringify(receipt)]);
      // Исключение откатывает и карточку, и её события. Ответ победителя читаем после отката.
      if (!updated.rowCount) throw Object.assign(new Error('Команда уже выполнена или письмо удалено'), { status: 409 });
    });
  } catch (error) {
    // Уникальный номер договора или обращение по этому письму могут остановить
    // второй запрос ещё до последней записи. Проверяем, завершилась ли та же команда.
    const row = (await pool.query<{ result: Receipt | null }>(read, params)).rows[0];
    if (!row?.result) throw error;
    return replay(command, row.result);
  }
}
