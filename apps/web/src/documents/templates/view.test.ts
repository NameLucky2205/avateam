import { describe, expect, it } from 'vitest';
import {
  appliesLabel, capitalizeSentence, contactIdOf, editionTitle, FIELD_STATE_TEXT, fillPlaces, findingPreview, findingTitle, lineChips, ownPartyRequisites, ruDate, sourceHref, verdictChip,
} from './view';
import type { DocumentLine, EditionRow, PreviewField } from './templates-api';

const edition: EditionRow = {
  id: 7, edition: 3, name: 'Договор.docx', number: 'У-015/26', docDate: '2026-10-12', attachmentId: 9,
  templateVersionId: 4, version: 2, createdAt: '2026-10-12T10:00:00Z',
};
const line = (patch: Partial<DocumentLine>): DocumentLine => ({
  rootId: 1, templateId: 1, templateName: 'Услуги', editions: [edition], changedFields: [], newTemplateVersion: false,
  lastComparison: null, ...patch,
});

describe('строка документа', () => {
  it('называет договор номером, датой, редакцией и версией шаблона', () => {
    expect(editionTitle(edition, 'Услуги')).toBe('Договор № У-015/26 от 12.10.2026 · ред. 3 · шаблон «Услуги» v2');
    expect(editionTitle({ ...edition, number: null }, null)).toBe('Договор.docx · ред. 3');
  });

  it('актуален, пока поля карточки не менялись', () => {
    expect(lineChips(line({}))).toEqual([{ text: 'актуален', tone: 'ok' }]);
  });

  it('называет изменившиеся поля и новую версию шаблона', () => {
    expect(lineChips(line({ changedFields: [{ key: 'party.inn', label: 'ИНН контрагента' }], newTemplateVersion: true }))).toEqual([
      { text: 'изменились: ИНН контрагента', tone: 'warn' },
      { text: 'новая версия шаблона', tone: 'warn' },
    ]);
  });

  it('если актуальность проверить нельзя — так и говорит, а не «актуален»', () => {
    expect(lineChips(line({ changedFields: null }))[0]?.text).toBe('актуальность не проверить');
  });

  it('показывает итог последней сверки', () => {
    const chips = lineChips(line({ lastComparison: { id: 1, verdict: 'differs', summary: 'есть отличия: 2 (изменено 2)', createdAt: '' } }));
    expect(chips[1]).toEqual({ text: 'сверка: есть отличия: 2 (изменено 2)', tone: 'warn' });
  });
});

describe('окно отличий', () => {
  it('заголовок находки — словами, с местом в документе', () => {
    expect(findingTitle({ type: 'changed', part: 'body' })).toBe('Изменён пункт');
    expect(findingTitle({ type: 'added', part: 'header' })).toBe('Добавлен пункт (верхний колонтитул)');
    // Жучок №223: отличие в сноске называется так, чтобы его нашли в Word.
    expect(findingTitle({ type: 'changed', part: 'footnote' })).toBe('Изменён пункт (сноска)');
    expect(findingTitle({ type: 'removed', part: 'endnote' })).toBe('Удалён пункт (концевая сноска)');
    expect(findingTitle({ type: 'value', part: 'body', field: { key: 'party.inn', label: 'ИНН контрагента', expected: '1', actual: '2' } }))
      .toBe('Другое значение: ИНН контрагента');
    expect(findingTitle({ type: 'revision', part: 'body', author: 'Юрист' })).toBe('Непринятая правка — Юрист');
  });

  it('вердикт сверки', () => {
    expect(verdictChip('match')).toEqual({ text: 'соответствует', tone: 'ok' });
    expect(verdictChip('impossible').text).toBe('сверка невозможна');
  });

  it('дата по-русски', () => {
    expect(ruDate('2026-10-12')).toBe('12.10.2026');
    expect(ruDate(null)).toBe('');
  });
});

describe('окно формирования', () => {
  it('контакт: из условий — не передаётся, «без контакта» — null, выбранный — его id', () => {
    expect(contactIdOf('terms')).toBeUndefined();
    expect(contactIdOf('none')).toBeNull();
    expect(contactIdOf(42)).toBe(42);
    expect(JSON.stringify({ contactId: contactIdOf('terms') })).toBe('{}');
  });

  it('пустое поле не отсылает «в карточку» — где заполнить, говорит колонка «Откуда»', () => {
    expect(FIELD_STATE_TEXT.empty).not.toMatch(/карточк/);
  });
});

// Жучок №202: шаблон с видом «Договор» предлагается и сделкам — в настройках это видно.
describe('для каких записей шаблон', () => {
  const types = [{ key: 'contract', name: 'Договор' }, { key: 'deal', name: 'Сделка' }, { key: 'task', name: 'Задача' }];
  it('договорный — для договоров и сделок; сделочный — только для сделок; без типа — для любых', () => {
    expect(appliesLabel('contract', types)).toBe('для записей: Договор, Сделка');
    expect(appliesLabel('deal', types)).toBe('для записей: Сделка');
    expect(appliesLabel(null, types)).toBe('для записей любого типа');
    expect(appliesLabel('unknown', types)).toBe('для записей: unknown');
  });
});

describe('куда идти заполнять пустое поле (GitLab #120, #122, #123)', () => {
  it('ссылки: карточка — путь записи, дело — Документооборот, настройки — «Договоры Word»', () => {
    expect(sourceHref({ kind: 'record', id: 60854 })).toBe('/record/60854');
    expect(sourceHref({ kind: 'case', id: 60851 })).toBe('/#view=documents&case=60851');
    expect(sourceHref({ kind: 'settings' })).toBe('/#view=settings&s=documents&tpl=word');
    expect(sourceHref(null)).toBeNull();
  });

  it('пустые обязательные поля собираются по месту, необязательные и заполненные — нет', () => {
    const field = (key: string, label: string, source: string, state: PreviewField['state'], optional = false): PreviewField =>
      ({ key, label, group: 'our', source, sourceLink: { kind: 'record', id: 5 }, value: null, state, optional });
    const places = fillPlaces([
      field('our.ogrn', 'ОГРН нашей организации', 'Карточка нашей организации (#5)', 'empty'),
      field('our.bank_bik', 'БИК банка нашей организации', 'Карточка нашей организации (#5)', 'empty'),
      field('our.kpp', 'КПП нашей организации', 'Карточка нашей организации (#5)', 'empty', true),
      field('our.inn', 'ИНН нашей организации', 'Карточка нашей организации (#5)', 'filled'),
      field('our.ceo', 'Руководитель нашей организации', 'Карточка нашей организации (#5)', 'hidden'),
    ]);
    expect(places).toEqual([{ source: 'Карточка нашей организации (#5)', href: '/record/5',
      labels: ['ОГРН нашей организации', 'БИК банка нашей организации'] }]);
  });
});

describe('реквизиты нашей организации в настройках (GitLab #122)', () => {
  it('у карточки с одним ИНН видно, чего не хватает', () => {
    const list = ownPartyRequisites({ title: 'ООО «Наша»', data: { inn: '1435000008' } });
    expect(list.filter((r) => r.filled).map((r) => r.key)).toEqual(['name', 'inn']);
    expect(list.find((r) => r.key === 'ogrn')).toEqual({ key: 'ogrn', label: 'ОГРН', filled: false });
    expect(list.map((r) => r.key)).not.toContain('email');
    expect(list.map((r) => r.key)).not.toContain('ceo_short');
    expect(list.map((r) => r.key)).not.toContain('requisites');
  });

  it('при заполненных полях карточки не требует производное ceo_short (W9-02)', () => {
    const list = ownPartyRequisites({
      title: 'ООО «Наша»',
      data: {
        legal_name: 'Общество с ограниченной ответственностью «Наша»',
        inn: '7700000016', kpp: '770001001', ogrn: '1027700000017',
        legal_address: 'г. Москва', bank_name: 'ПАО Банк', bank_bik: '044525225',
        bank_account: '40702810000000000001', bank_corr: '30101810400000000225',
        ceo: 'Иванова Елена Петровна', ceo_post: 'Генеральный директор',
        signer: 'Генерального директора Ивановой Елены Петровны, действующей на основании Устава',
      },
    });
    expect(list.every((r) => r.filled)).toBe(true);
  });

  it('findingPreview заменяет сырые теги {{...}} понятными названиями полей (W9-11)', () => {
    expect(findingPreview({ type: 'changed', part: 'body', reference: 'ИНН {{party.inn}}, КПП {{party.kpp?}}' }))
      .toBe('ИНН «ИНН контрагента», КПП «КПП контрагента»');
    expect(findingPreview({
      type: 'value', part: 'body',
      field: { key: 'party.inn', label: 'ИНН контрагента', expected: '7701234567', actual: '7700000000' },
    })).toBe('7701234567 → 7700000000');
    expect(capitalizeSentence('в документе нет текста')).toBe('В документе нет текста');
  });

  it('юридический адрес берётся и из «Адреса из исходной базы», как при формировании', () => {
    const list = ownPartyRequisites({ title: null, data: { address: 'г. Якутск' } });
    expect(list.find((r) => r.key === 'legal_address')?.filled).toBe(true);
    expect(list.find((r) => r.key === 'name')?.filled).toBe(false);
  });
});
