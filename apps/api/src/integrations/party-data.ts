import { isEmail, phoneError } from '@avateam/shared';
/** Pure mapping shared by interactive enrichment and the resumable import. */
export type PartyRaw = { value?: string; unrestricted_value?: string; data?: Record<string, any> };
const text = (v: unknown): string => typeof v === 'string' ? v.trim() : '';
// Контрольная сумма ИНН — одна на сервер и форму (shared/requisites.ts, жучок №118).
export { isValidInn as validInn } from '@avateam/shared';
export function normalizedPartyName(value: string): string {
  return value.toLowerCase().replace(/ё/g,'е').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
}
export function partyFields(s: PartyRaw, checkedAt = new Date().toISOString()): Record<string, unknown> {
  const d = s.data ?? {};
  const emails = [...new Set<string>((d.emails ?? []).map((x: any) => text(x.value)).filter(Boolean))];
  const phones = [...new Set<string>((d.phones ?? []).map((x: any) => text(x.value)).filter(Boolean))];
  const statuses: Record<string,string> = { ACTIVE:'Действующая',LIQUIDATING:'Ликвидируется',LIQUIDATED:'Ликвидирована',BANKRUPT:'Банкротство',REORGANIZING:'Реорганизуется' };
  const date = d.state?.registration_date;
  const fields: Record<string,unknown> = {
    inn:text(d.inn),kpp:text(d.kpp),ogrn:text(d.ogrn),legal_name:text(d.name?.full_with_opf),
    organization:text(s.value),legal_address:text(d.address?.unrestricted_value)||text(d.address?.value),
    ceo:text(d.management?.name),party_status:statuses[d.state?.status] ?? '',
    kind:d.type === 'INDIVIDUAL' ? 'ИП' : 'Компания',
    // В «Телефон» и «Email» — первое значение, которое пройдёт проверку формата при
    // записи (жучок №118): одно странное значение реестра не роняет заполнение по ИНН.
    email:emails.find((e) => isEmail(e)) ?? '',emails:emails.join('\n'),phone:phones.find((p) => !phoneError(p)) ?? '',phones:phones.join('\n'),
    okved:text(d.okved),okpo:text(d.okpo),opf:text(d.opf?.full),
    registration_date:typeof date === 'number' && Number.isFinite(date) ? new Date(date).toISOString().slice(0,10) : '',
    dadata_checked_at:checkedAt,enrichment_status:'Заполнено из DaData',
    _dadata:{source:'DaData findById/party',checkedAt,suggestion:s},
  };
  return Object.fromEntries(Object.entries(fields).filter(([,v]) => v !== ''));
}
/** Preserve user values; retain the complete provider response including nested addresses. */
export function mergePartyFields(existing: Record<string,unknown>, incoming: Record<string,unknown>): Record<string,unknown> {
  const patch: Record<string,unknown> = {};
  for(const [key,value] of Object.entries(incoming)) {
    if(key === '_dadata' || key === 'dadata_checked_at' || key === 'enrichment_status') patch[key]=value;
    else if(key === 'emails' || key === 'phones') {
      patch[key]=[...new Set([text(existing[key]),text(value)].flatMap(v=>v.split(/\n/)).filter(Boolean))].join('\n');
    } else if(existing[key] == null || existing[key] === '') patch[key]=value;
  }
  return patch;
}
/** No name-only auto assignment: require an exact name AND locality/postcode from source. */
export function chooseParty(title: string, address: string, suggestions: PartyRaw[]): PartyRaw | null {
  const name=normalizedPartyName(title);
  const addr=normalizedPartyName(address);
  if(name.length < 5 || !addr || suggestions.length >= 20) return null;
  const candidates=suggestions.filter(s => {
    const d=s.data??{};
    if(d.type !== 'LEGAL' || d.branch_type !== 'MAIN') return false;
    const names=[s.value,d.name?.full_with_opf,d.name?.short_with_opf,d.name?.full,d.name?.short].map(v=>normalizedPartyName(text(v)));
    if(!names.includes(name))return false;
    const a=d.address?.data??{};
    const postcode=text(a.postal_code);
    const town=normalizedPartyName(text(a.settlement)||text(a.city));
    return Boolean((postcode && addr.split(' ').includes(postcode)) || (town.length >= 4 && ` ${addr} `.includes(` ${town} `)));
  });
  const unique=new Map(candidates.map(s=>[`${s.data?.inn}/${s.data?.kpp}`,s]));
  return unique.size===1 ? [...unique.values()][0]! : null;
}

/** INN/KPP can have historical duplicates. OGRN is a required discriminator when known. */
export function uniquePartyByIds(rows: PartyRaw[], inn: string, kpp?: string, ogrn?: string): PartyRaw | null {
  const exact=rows.filter(s=>s.data?.inn===inn && (!kpp || s.data?.kpp===kpp) && (!ogrn || s.data?.ogrn===ogrn));
  return exact.length===1 ? exact[0]! : null;
}
