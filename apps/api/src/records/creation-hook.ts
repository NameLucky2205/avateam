import type { RecordCreate } from '@avateam/shared';
import type { PoolClient } from 'pg';

// Доступно только серверу. Связанные изменения коммитятся вместе с записью и её событиями.
export const finishRecordCreation = Symbol('finishRecordCreation');
export type CreationRecord = RecordCreate & {
  [finishRecordCreation]?: (client: PoolClient, recordId: number) => Promise<void>;
};
