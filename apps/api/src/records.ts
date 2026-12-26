// Доменный фасад записей: сохраняет публичный контракт `./records.js` для всех
// маршрутов, воркеров, MCP и тестов, делегируя реализацию тематическим модулям
// в `./records/*` (без циклических зависимостей).

export {
  type Viewer,
  memberScopeSql,
  recordReadScopeSql,
  recordVisibleTo,
} from './records/scope.js';

export {
  type RecordActorFacts,
  isDevTask,
  withDefaultDevAssignee,
  recordActorFacts,
  rightsOfViewer,
  assertMayChangeTask,
} from './records/rights.js';

export {
  type AssigneeRole,
  isRecordAuditor,
  assertMayRemoveMembers,
  addAssignee,
  removeAssignee,
} from './records/assignees.js';

export {
  listRecordActionsBefore,
} from './records/feed.js';

export {
  getRecord,
} from './records/read.js';

export {
  type SearchOpts,
  type SearchResult,
  type CountOpts,
  type CountResult,
  listRecords,
  listMyRecordsForDay,
  searchRecordsByFilter,
  countRecordsByBuckets,
} from './records/query.js';

export {
  type HistoryEntry,
  recordHistory,
} from './records/history.js';

export {
  deleteRecord,
  restoreRecord,
  listTrash,
} from './records/trash.js';

export {
  type FunnelStage,
  type FunnelSource,
  type FunnelOwner,
  type Funnel,
  type StatusOutcome,
  STATUS_OUTCOME_SQL,
  readOutcome,
  getFunnel,
} from './records/funnel.js';

export {
  validateCompositeData,
  checkRecordCreate,
} from './records/validation.js';

export {
  type SetStatusOpts,
  setStatus,
  setStatusInTransaction,
} from './records/status.js';

export {
  type AddCommentOpts,
  parseMentionLogins,
  linkMentionedRecords,
  addComment,
  toggleReaction,
  aiDraftForRecord,
} from './records/comments.js';

export {
  createRecord,
  moveRecord,
  updateRecord,
  updateRecordWithoutResult,
  cloneRecord,
} from './records/mutations.js';
