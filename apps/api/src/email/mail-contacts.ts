import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { can, getFieldPermissions } from '../permissions.js';
import type { Role } from '../auth/sessions.js';
import { createRecord } from '../records.js';
import { contactAddressScopeSql, contactReaderOf, type ContactViewer } from './contact-visibility.js';

export interface AddressContact { id: number; name: string; }

async function matchingContacts(viewer: ContactViewer, email: string): Promise<AddressContact[]> {
  const params: unknown[] = [await accountId(),email];
  const scope = contactAddressScopeSql(await contactReaderOf(viewer),params,'$2');
  const rows = (await pool.query(`SELECT r.id,r.title AS name
    FROM mail_contact_addresses ca JOIN records r ON r.id=ca.record_id AND r.account_id=ca.account_id
    WHERE ca.account_id=$1 AND ca.email=$2 AND r.deleted_at IS NULL ${scope}
    ORDER BY lower(r.title),r.id LIMIT 20`,params)).rows;
  return rows.map(r => ({ id:Number(r.id),name:r.name }));
}

async function mayCreateContact(viewer: ContactViewer): Promise<boolean> {
  const role = viewer.role as Role;
  if (!(await can('contact',role,'view')) || !(await can('contact',role,'create'))) return false;
  if (role!=='member') return true;
  const emailRule=(await getFieldPermissions('contact')).find(r => r.role==='member' && r.fieldKey==='email');
  return emailRule==null || (emailRule.canView && emailRule.canEdit);
}

export async function contactsByAddress(viewer: ContactViewer, address: string): Promise<{
  contacts: AddressContact[]; canCreate: boolean;
}> {
  return { contacts:await matchingContacts(viewer,address.trim().toLowerCase()),canCreate:await mayCreateContact(viewer) };
}

// API сейчас работает одним процессом, как и защита форм в idempotency.ts.
// Сериализуем только создание одного адреса; каждый ожидающий запрос заново
// проверяет свои права. Результат другого сотрудника никогда не кешируем.
const creations = new Map<string,Promise<void>>();
export async function contactFromAddress(viewer: ContactViewer, input: { email: string; name: string }): Promise<{
  contacts: AddressContact[]; created: boolean;
}> {
  const email = input.email.trim().toLowerCase();
  const key = `${await accountId()}:${email}`;
  const previous = creations.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>(resolve => { release=resolve; });
  creations.set(key,current);
  await previous;
  try {
    const contacts = await matchingContacts(viewer,email);
    if (contacts.length) return { contacts,created:false };
    if (!(await mayCreateContact(viewer))) {
      throw Object.assign(new Error('Недостаточно прав для добавления контакта'),{ status:403 });
    }
    // Обычное создание сохраняет проверки полей, команды, обязательных
    // реквизитов и автора. Коммерческую группу и компанию не назначаем.
    const record = await createRecord({ objectTypeKey:'contact',title:input.name.trim() || email,data:{ email },assigneeIds:[] },viewer.userId);
    return { contacts:[{ id:Number(record.id),name:record.title }],created:true };
  } finally {
    release();
    if (creations.get(key)===current) creations.delete(key);
  }
}
