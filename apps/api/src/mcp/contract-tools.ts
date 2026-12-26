// Типовые договоры по MCP: создать (contract_create) и прочитать реестр
// (contract_list). Обёртки над теми же функциями, что у HTTP-маршрутов
// (contracts/create.ts, contracts/list.ts): права на создание договора и
// контрагента, правило о недействующей организации и видимость строк реестра
// проверяются там, а не здесь, — обойти их вызовом инструмента нельзя.

import { CONTRACT_KIND_KEYS, CONTRACT_KINDS } from '@avateam/shared';
import { createContract } from '../contracts/create.js';
import { listContracts } from '../contracts/list.js';
import { contractListQuery } from '../contracts/routes.js';
import type { McpTool } from './args.js';

const KINDS = CONTRACT_KIND_KEYS.map((key) => `${key} — ${CONTRACT_KINDS[key].label}`).join('; ');
const kindProperty = { type: 'string', enum: CONTRACT_KIND_KEYS, description: `Вид договора: ${KINDS}` };

export const contractTools: McpTool[] = [
  {
    name: 'contract_create',
    description: 'Создать типовой договор (NDA или партнёрский): организация сверяется с ЕГРЮЛ по ИНН (DaData), карточка контрагента '
      + 'находится или заводится, договор получает следующий номер в реестре и формируется .docx по шаблону. '
      + 'Ликвидированной организации договор не создаётся. Если организация ликвидируется, банкротится или реорганизуется, сервер '
      + 'отвечает отказом с предупреждением: покажи его человеку и повтори с confirmInactive=true только после его согласия; '
      + 'так же с confirmUnverified, когда ЕГРЮЛ недоступен. Ответ: договор с номером, контрагент, document.downloadUrl, document.template (версия шаблона и sha256, по которым сформирован документ), '
      + 'warnings (например, ссылка на партнёрское соглашение взята из реестра) и missing — чего не хватило, если документ не сформирован. '
      + 'Требует право создания договоров.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: kindProperty,
        inn: { type: 'string', description: 'ИНН контрагента: 10 цифр у организации, 12 у ИП. Не нужен, если задан counterpartyId с ИНН в карточке' },
        kpp: { type: 'string', description: 'КПП — когда у ИНН несколько подразделений' },
        counterpartyId: { type: 'integer', minimum: 1, description: 'id карточки контрагента, если она уже есть' },
        dealId: { type: 'integer', minimum: 1, description: 'id сделки, с которой связать договор' },
        docDate: { type: 'string', description: 'Дата договора ГГГГ-ММ-ДД; по умолчанию — сегодня в поясе организации' },
        validUntil: { type: 'string', description: 'Срок действия договора ГГГГ-ММ-ДД (необязательно)' },
        signer: { type: 'string', description: '«В лице кого» в родительном падеже: «Генерального директора Иванова Ивана Ивановича, действующего на основании Устава». '
          + 'Без него берётся подсказка из ЕГРЮЛ — падеж в ней стоит проверить' },
        accessPersons: { type: 'array', minItems: 1, maxItems: 20, description: 'Только для NDA, обязательно (п. 3 соглашения): лица Стороны 2 с доступом к конфиденциальной информации',
          items: { type: 'object', properties: { name: { type: 'string', description: 'ФИО' }, email: { type: 'string' } }, required: ['name', 'email'], additionalProperties: false } },
        relatedNumber: { type: 'string', description: 'Только для NDA (п. 6): номер партнёрского соглашения. Вместе с relatedDate; без них берётся последний партнёрский договор контрагента из реестра' },
        relatedDate: { type: 'string', description: 'Только для NDA (п. 6): дата партнёрского соглашения ГГГГ-ММ-ДД' },
        bankBik: { type: 'string', description: 'БИК банка контрагента: название и корр. счёт подставятся из справочника' },
        bankAccount: { type: 'string', description: 'Расчётный счёт контрагента, 20 цифр' },
        confirmInactive: { type: 'boolean', description: 'Продолжить с недействующей (но не ликвидированной) организацией — только после согласия человека' },
        confirmUnverified: { type: 'boolean', description: 'Продолжить без проверки по ЕГРЮЛ — только после согласия человека и только по существующей карточке' },
      },
      required: ['kind'],
      additionalProperties: false,
    },
    handler: async (args, viewer) => createContract(args, viewer),
  },
  {
    name: 'contract_list',
    description: 'Реестр типовых договоров с учётом прав: номер, дата, вид, контрагент и ИНН, сделка, статус карточки, вложение последней редакции, template — по какой редакции шаблона он сформирован '
      + '(версия шаблона, sha256 файла шаблона, номер редакции) и templateHistory — все формирования по порядку. '
      + 'Фильтры: kind, status (ключ статуса договора или historical — внесённые из архива), q (номер, контрагент, ИНН). '
      + 'Возвращает rows, total и statuses — допустимые значения фильтра status.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: kindProperty,
        status: { type: 'string', description: 'Ключ статуса договора или historical' },
        q: { type: 'string', description: 'Поиск по номеру, названию контрагента и ИНН' },
        limit: { type: 'integer', minimum: 1, maximum: 200, default: 50 },
        offset: { type: 'integer', minimum: 0, default: 0 },
      },
      additionalProperties: false,
    },
    handler: async (args, viewer) => listContracts(contractListQuery.parse(args === undefined ? {} : args), viewer),
  },
];
