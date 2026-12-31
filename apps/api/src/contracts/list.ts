// Реестр договоров для человека и агента: право — как на список договоров.

import type { ContractRegisterPage } from '@avateam/shared';
import { can } from '../permissions.js';
import { withRecordActor, type Viewer } from '../records/scope.js';
import { listRegister, type RegisterQuery } from './register.js';

/**
 * Реестр видит сотрудник с правом просмотра договоров; клиенту с личным
 * кабинетом он не отдаётся вовсе — в нём чужие контрагенты и номера.
 * Какие строки и контрагенты видны внутри — решает listRegister по видимости карточек.
 */
export async function listContracts(query: RegisterQuery, viewer: Viewer): Promise<ContractRegisterPage> {
  return withRecordActor(viewer.userId, async () => {
    if (viewer.isStaff === false || !(await can('contract', viewer.role, 'view'))) {
      throw Object.assign(new Error('Недостаточно прав: реестр договоров вам недоступен'), { status: 403 });
    }
    return listRegister(query, viewer);
  });
}
