import type { Role } from '../auth/sessions.js';
import { hiddenFieldForMemberSql } from '../permissions.js';
import { recordReadScopeSql } from '../records.js';
import { additionalContactEmailMatchSql } from './contact-address.js';
import { buildClientCorrespondenceSql } from './mail-query-filter.js';
import { readScopeOf, type ReadScope } from '../dev/project-access.js';

export interface ContactViewer { userId: number; role: string; }
export interface ContactReader extends ContactViewer { readScope: ReadScope; }

export async function contactReaderOf(viewer: ContactViewer): Promise<ContactReader> {
  return { ...viewer,readScope:await readScopeOf({ ...viewer,role:viewer.role as Role,isStaff:true }) };
}

/** Один и тот же доступ для адреса в письме и виртуальной полки «Клиенты». */
export function contactAddressScopeSql(viewer: ContactReader, params: unknown[], addressSql: string): string {
  const scope = recordReadScopeSql({ ...viewer, role:viewer.role as Role, isStaff:true }, params,viewer.readScope);
  if (viewer.role !== 'member') return scope;
  // Таблица адресов включает оба поля. Скрытое дополнительное поле не должно
  // раскрывать даже сам факт, что такой адрес записан в справочнике.
  const primary = `(NOT ${hiddenFieldForMemberSql('r.object_type_id', "'email'")}
    AND lower(btrim(r.data->>'email'))=lower(btrim(${addressSql})))`;
  const extra = `(NOT ${hiddenFieldForMemberSql('r.object_type_id', "'emails'")}
    AND ${additionalContactEmailMatchSql(addressSql)})`;
  return `${scope} AND (${primary} OR ${extra})`;
}

/** Точный индексный поиск: без перебора всего справочника под RLS (#111). */
export function visibleContactExistsSql(viewer: ContactReader, params: unknown[], addressSql: string): string {
  return `EXISTS (SELECT 1 FROM mail_contact_addresses ca
    JOIN records r ON r.id=ca.record_id AND r.account_id=ca.account_id
    WHERE ca.account_id=m.account_id AND ca.email=lower(btrim(${addressSql}))
      AND r.deleted_at IS NULL ${contactAddressScopeSql(viewer,params,addressSql)} OFFSET 0)`;
}

export function clientCorrespondenceSql(viewer: ContactReader, params: unknown[]): string {
  return buildClientCorrespondenceSql(addressSql => visibleContactExistsSql(viewer,params,addressSql));
}

export function visibleContactJoinSql(viewer: ContactReader, params: unknown[]): string {
  const scope = recordReadScopeSql({ ...viewer,role:viewer.role as Role,isStaff:true },params,viewer.readScope);
  return `LEFT JOIN LATERAL (SELECT r.id,r.title,r.counterparty_id AS org_ref FROM records r
    WHERE r.id=m.contact_id AND r.account_id=m.account_id AND r.deleted_at IS NULL ${scope}
    OFFSET 0
  ) c ON TRUE`;
}

/**
 * Организация контакта письма (после visibleContactJoinSql, псевдоним org).
 * С тем же доступом, что и сам контакт: организацию, которую сотрудник не
 * видит, письмо ему не называет (владелец 09.12.2026: «к какому контрагенту
 * прикреплён контакт — в письме не видно»).
 */
export function visibleContactOrgJoinSql(viewer: ContactReader, params: unknown[]): string {
  const scope = recordReadScopeSql({ ...viewer,role:viewer.role as Role,isStaff:true },params,viewer.readScope);
  return `LEFT JOIN LATERAL (SELECT r.id,r.title FROM records r
    WHERE r.id=c.org_ref AND r.account_id=m.account_id AND r.deleted_at IS NULL ${scope}
    OFFSET 0
  ) org ON TRUE`;
}
