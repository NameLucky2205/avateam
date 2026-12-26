// Для сверки движения нужны шапки. Из расшифровки БП читаем только связи,
// по которым можно проверить договор и поступление от поставщика.
const doc = 'Ref_Key,Date,Number,Posted,DeletionMark,СуммаДокумента';
const bank = doc + ',НазначениеПлатежа';
const bp = bank + ',ВалютаДокумента_Key,Организация_Key,ВидОперации,Контрагент,Контрагент_Type,'
  + 'ДоговорКонтрагента_Key,ДокументОснование,ДокументОснование_Type,'
  + 'РасшифровкаПлатежа/ДоговорКонтрагента_Key,РасшифровкаПлатежа/СчетНаОплату_Key';
const unf = bank + ',ВалютаДенежныхСредств_Key,Контрагент_Key';
const receipt = doc + ',ВалютаДокумента_Key,Организация_Key,Контрагент_Key,ДоговорКонтрагента_Key,СчетНаОплатуПоставщика_Key';

export const controlEntities = {
  bpIncome: { entity: 'Document_ПоступлениеНаРасчетныйСчет', fields: bp, dateField: 'Date', source: 'accounting' },
  bpOutcome: { entity: 'Document_СписаниеСРасчетногоСчета', fields: bp, dateField: 'Date', source: 'accounting' },
  unfIncome: { entity: 'Document_ПоступлениеНаСчет', fields: unf, dateField: 'Date', source: 'unf' },
  unfOutcome: { entity: 'Document_РасходСоСчета', fields: unf, dateField: 'Date', source: 'unf' },
  receipts: { entity: 'Document_ПоступлениеТоваровУслуг', fields: receipt, dateField: 'Date', source: 'accounting' },
} as const;
