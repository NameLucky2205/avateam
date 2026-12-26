// Шаблоны типовых договоров из репозитория → шаблоны .docx аккаунта.
//
// Файлы лежат в apps/api/templates/contracts (или в каталоге из
// CONTRACT_TEMPLATES_DIR): partner.docx, nda.docx — имена в shared/contracts.ts.
// Заменить текст договора — заменить файл; код не трогается. При первом
// обращении и после каждой замены файла сервер заводит в аккаунте шаблон
// (document_templates.system_key) или новую его версию — дальше работает
// обычный движок: предпросмотр полей, редакции, сверка экземпляра клиента.
//
// Версия из файла помечена source.kind = 'builtin' и sha256 файла. Сравниваем
// с последней ТАКОЙ версией, а не с текущей: администратор вправе загрузить
// свою версию через «Настройки → Шаблоны документов», и неизменившийся файл
// репозитория её не затирает. Изменился файл — выходит новая версия поверх.

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONTRACT_KINDS, type ContractKindKey, t } from '@avateam/shared';
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import {
  addTemplateVersion, createDocxTemplate, getDocxTemplate, type DocxTemplate,
} from '../document-workflows/templates/store.js';

const DEFAULT_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'templates', 'contracts');

export function contractTemplatesDir(): string {
  return process.env.CONTRACT_TEMPLATES_DIR?.trim() || DEFAULT_DIR;
}

export function contractTemplatePath(kind: ContractKindKey): string {
  return join(contractTemplatesDir(), CONTRACT_KINDS[kind].templateFile);
}

/** Файл шаблона вида. Нет файла — отказ, который называет, что и куда положить. */
export async function readContractTemplate(kind: ContractKindKey): Promise<Buffer> {
  try {
    return await readFile(contractTemplatePath(kind));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    throw Object.assign(new Error(`Нет файла шаблона «${CONTRACT_KINDS[kind].templateFile}» для договора «${CONTRACT_KINDS[kind].label}» — `
      + 'положите его в каталог шаблонов типовых договоров'), { status: 409, code: 'template_missing' });
  }
}

type Ready = DocxTemplate & { current: NonNullable<DocxTemplate['current']> };

async function templateIdOf(kind: ContractKindKey): Promise<number | null> {
  const row = (await pool.query('SELECT id FROM document_templates WHERE account_id = $1 AND system_key = $2',
    [await accountId(), kind])).rows[0];
  return row ? Number(row.id) : null;
}

/** sha256 файла репозитория, из которого сделана последняя «встроенная» версия шаблона. */
async function lastBuiltinSha(templateId: number): Promise<string | null> {
  const row = (await pool.query(`SELECT source->>'sha256' AS sha FROM document_template_versions
    WHERE template_id = $1 AND source->>'kind' = 'builtin' ORDER BY version DESC LIMIT 1`, [templateId])).rows[0];
  return (row?.sha as string | null) ?? null;
}

/**
 * Шаблон вида в аккаунте, приведённый в соответствие с файлом репозитория.
 * Два одновременных первых обращения: второе упирается в уникальный индекс
 * (account_id, system_key) и берёт шаблон, заведённый первым.
 */
export async function ensureContractTemplate(kind: ContractKindKey, userId: number): Promise<Ready> {
  const def = CONTRACT_KINDS[kind];
  const buf = await readContractTemplate(kind);
  const sha256 = createHash('sha256').update(buf).digest('hex');
  const source = { kind: 'builtin' as const, sha256 };
  let id = await templateIdOf(kind);
  if (id == null) {
    try {
      id = (await createDocxTemplate({
        name: def.templateName, objectTypeKey: 'contract', contractKind: def.kindValue, systemKey: kind,
        settings: { numberRule: def.numberRule },
      }, buf, def.templateFile, userId, source)).id;
    } catch (error) {
      if ((error as { code?: string }).code !== '23505') throw error;
      id = await templateIdOf(kind);
      if (id == null) throw error;
    }
  } else if ((await lastBuiltinSha(id)) !== sha256) {
    await addTemplateVersion(id, buf, def.templateFile, userId, source);
  }
  // getDocxTemplate нормализует и сохраняет фактическое правило нумерации встроенного шаблона.
  const template = await getDocxTemplate(id);
  if (!template?.current) throw Object.assign(new Error(t('Шаблон договора «{v0}» не удалось подготовить', { v0: def.label })), { status: 409 });
  if (!template.isActive) {
    throw Object.assign(new Error(t('Шаблон «{v0}» выключен в настройках шаблонов документов — включите его, чтобы формировать договор', { v0: template.name })), { status: 409 });
  }
  return template as Ready;
}
