import {describe,it,expect} from 'vitest';
import {validInn,chooseParty,partyFields,mergePartyFields,uniquePartyByIds} from './party-data.js';
const party=(inn='7700000016',kpp='770001001',town='Казань')=>({value:'ООО «ПРИМЕР»',data:{inn,kpp,type:'LEGAL',branch_type:'MAIN',name:{short_with_opf:'ООО "ПРИМЕР"',full:'ПРИМЕР'},address:{value:'Казань',data:{city:town,postal_code:'420000'}}}});
describe('counterparty identity and enrichment',()=>{
 it('disambiguates repeated INN/KPP by OGRN and rejects a mismatched OGRN',()=>{
  const rows=[{...party(),data:{...party().data,ogrn:'1111111111111'}},{...party(),data:{...party().data,ogrn:'2222222222222'}}];
  expect(uniquePartyByIds(rows,'7700000016','770001001')).toBeNull();
  expect(uniquePartyByIds(rows,'7700000016','770001001','2222222222222')).toBe(rows[1]);
  expect(uniquePartyByIds(rows,'7700000016','770001001','3333333333333')).toBeNull();
 });
 it('validates both INN lengths and rejects phone/checksum/zero garbage',()=>{
  expect(validInn('7700000023')).toBe(true);expect(validInn('7700000016')).toBe(true);
  expect(validInn('500100732259')).toBe(true);
  for(const s of ['7707083894','0000000000','79001234569','500100732250','123'])expect(validInn(s)).toBe(false);
 });
 it('requires a source locality and exact normalized name; never selects the first result',()=>{
  expect(chooseParty('ООО ПРИМЕР','г. Казань, ул. Ленина', [party()])?.data?.inn).toBe('7700000016');
  expect(chooseParty('ООО ПРИМЕР','', [party()])).toBeNull();
  expect(chooseParty('ООО ПРИМЕР','Казань', Array.from({length:20},()=>party()))).toBeNull();
  expect(chooseParty('ООО ПРИМЕР','Москва', [party()])).toBeNull();
  expect(chooseParty('ПРИМЕР сервис','Казань', [party()])).toBeNull();
  expect(chooseParty('ПРИМЕР','Казань', [party(),party('7700000023')])).toBeNull();
 });
 it('does not confuse branches or match individuals by name',()=>{
  expect(chooseParty('ПРИМЕР','Казань',[party(),party('7700000016','770002002')])).toBeNull();
  expect(chooseParty('ПРИМЕР','Казань',[{...party(),data:{...party().data,type:'INDIVIDUAL'}}])).toBeNull();
 });
 it('keeps the full response, all supplied emails/phones and address structure',()=>{
  const raw={...party(),data:{...party().data,emails:[{value:'one@example.test'},{value:'two@example.test'}],phones:[{value:'+7 123'}],founders:[{name:'Founder'}]}};
  const fields=partyFields(raw,'2026-09-29T00:00:00Z');
  expect(fields.email).toBe('one@example.test');expect(fields.emails).toBe('one@example.test\ntwo@example.test');
  expect((fields._dadata as any).suggestion).toEqual(raw);
 });
 it('fills empty values and preserves manual values and distinct additional addresses',()=>{
  expect(mergePartyFields({inn:'123',email:'manual@example.test',emails:'old@example.test',legal_address:''},{inn:'456',email:'provider@example.test',emails:'old@example.test\nprovider@example.test',legal_address:'New address'})).toEqual({emails:'old@example.test\nprovider@example.test',legal_address:'New address'});
 });
});
