// Склейка дубля во входящих разработки с переносом вложений, наблюдателей,
// связей и ссылки на GitLab issue (GitLab #354, #157).

import { tx } from '../db.js';
import { assertMayHandleTicket } from '../helpdesk/rights.js';
import { transferBlockingLinksInTx } from '../blocking-links.js';
import { linkDuplicateRecord } from '../links.js';
import { accountId } from '../metamodel.js';
import {
  addComment,
  updateRecordWithoutResult,
  type Viewer,
} from '../records.js';
import { setStatusClosingChildren } from '../records-open-children.js';
import { assertCanTriageRecord, httpError, MAX_INTAKE_REASON_LEN } from './intake-common.js';

export interface MergeDuplicateInput {
  targetRecordId: number;
  reason?: string;
}

/**
 * Склеить дубль с оригиналом:
 *   • создаёт связь 'duplicate' (source → target);
 *   • переносит вложения (record_attachments) без нарушения uq_record_attachments_external;
 *   • переносит исполнителей/наблюдателей (record_assignees);
 *   • переносит обычные связи (record_links);
 *   • копирует ссылку на GitLab issue в target data._mergedIssueUrls;
 *   • закрывает исходную запись со статусом cancelled и резолюцией duplicate,
 *     оставляет комментарии в обеих задачах.
 */
export async function mergeDuplicateIntakeRecord(
  sourceRecordId: number,
  input: MergeDuplicateInput,
  viewer: Viewer,
): Promise<{
  ok: true;
  recordId: number;
  targetRecordId: number;
  state: 'duplicate';
  resolution: 'duplicate';
  transferredAttachments: number;
  transferredWatchers: number;
  transferredLinks: number;
  sourceGitIssueUrl: string | null;
  statusTo: string | null;
}> {
  const targetRecordId = Math.trunc(Number(input.targetRecordId));
  if (!Number.isSafeInteger(targetRecordId) || targetRecordId <= 0) {
    throw httpError(400, 'Укажите корректный номер основной задачи (targetRecordId)');
  }
  if (targetRecordId === sourceRecordId) {
    throw httpError(400, 'Нельзя склеить задачу саму с собой');
  }
  const reason = input.reason?.trim().slice(0, MAX_INTAKE_REASON_LEN) || undefined;

  const source = await assertCanTriageRecord(sourceRecordId, viewer);
  const target = await assertCanTriageRecord(targetRecordId, viewer);
  await assertMayHandleTicket(sourceRecordId, { userId: viewer.userId, role: viewer.role });
  // Склейка копирует исполнителей и вложения в цель — проверяем право вести целевое обращение (#732).
  await assertMayHandleTicket(targetRecordId, { userId: viewer.userId, role: viewer.role });

  // Связь 'duplicate' проверяет отсутствие циклов и цепочек дублей.
  await linkDuplicateRecord(sourceRecordId, targetRecordId);

  const acc = await accountId();

  const transferred = await tx(async (c) => {
    // 1. Перенос вложений без конфликта по uq_record_attachments_external.
    const attRes = await c.query(
      `UPDATE record_attachments src
          SET record_id = $2
        WHERE src.record_id = $1
          AND src.account_id = $3
          AND (
            src.external_id IS NULL
            OR NOT EXISTS (
              SELECT 1 FROM record_attachments dst
               WHERE dst.record_id = $2
                 AND dst.source IS NOT DISTINCT FROM src.source
                 AND dst.external_id = src.external_id
            )
          )`,
      [sourceRecordId, targetRecordId, acc],
    );

    // 2. Перенос исполнителей, участников и наблюдателей.
    const watchRes = await c.query(
      `INSERT INTO record_assignees (record_id, user_id, role)
       SELECT $2, user_id, role
         FROM record_assignees
        WHERE record_id = $1
       ON CONFLICT (record_id, user_id, role) DO NOTHING`,
      [sourceRecordId, targetRecordId],
    );

    // 3. Перенос прочих связей, кроме петли и дублей; блокировки проверяем на цикл (GitLab #407).
    const outLinksRes = await c.query(
      `INSERT INTO record_links (from_id, to_id, kind)
       SELECT $2, to_id, kind
         FROM record_links
        WHERE from_id = $1 AND to_id <> $2 AND kind NOT IN ('duplicate', 'blocks', 'depends')
       ON CONFLICT (from_id, to_id, kind) DO NOTHING`,
      [sourceRecordId, targetRecordId],
    );
    const inLinksRes = await c.query(
      `INSERT INTO record_links (from_id, to_id, kind)
       SELECT from_id, $2, kind
         FROM record_links
        WHERE to_id = $1 AND from_id <> $2 AND kind NOT IN ('duplicate', 'blocks', 'depends')
       ON CONFLICT (from_id, to_id, kind) DO NOTHING`,
      [sourceRecordId, targetRecordId],
    );
    const transferredBlocking = await transferBlockingLinksInTx(c, sourceRecordId, targetRecordId, 'copy');

    // 4. Ссылка на GitLab issue исходной записи.
    const gitLink = (await c.query<{ webUrl: string | null; repoPath: string; issueIid: number }>(
      `SELECT web_url AS "webUrl", repo_path AS "repoPath", issue_iid AS "issueIid"
         FROM git_issue_links
        WHERE account_id = $1 AND record_id = $2
        ORDER BY id DESC
        LIMIT 1`,
      [acc, sourceRecordId],
    )).rows[0];

    // 5. Фиксируем состояние разбора.
    await c.query(
      `INSERT INTO dev_intake_state (
         record_id, account_id, state, snoozed_until, wait_author_reply,
         resolution, duplicate_of_id, triaged_by, triaged_at, updated_at
       )
       VALUES ($1, $2, 'duplicate', NULL, FALSE, 'duplicate', $3, $4, now(), now())
       ON CONFLICT (record_id) DO UPDATE
         SET state = 'duplicate',
             snoozed_until = NULL,
             wait_author_reply = FALSE,
             resolution = 'duplicate',
             duplicate_of_id = EXCLUDED.duplicate_of_id,
             triaged_by = EXCLUDED.triaged_by,
             triaged_at = now(),
             updated_at = now()`,
      [sourceRecordId, acc, targetRecordId, viewer.userId],
    );

    return {
      transferredAttachments: attRes.rowCount ?? 0,
      transferredWatchers: watchRes.rowCount ?? 0,
      transferredLinks: (outLinksRes.rowCount ?? 0) + (inLinksRes.rowCount ?? 0) + transferredBlocking,
      sourceGitIssueUrl: gitLink ? (gitLink.webUrl || `${gitLink.repoPath}#${gitLink.issueIid}`) : null,
    };
  });

  // Сохраняем ссылку на склеенный GitLab issue в целевой задаче, чтобы ничего не потерялось.
  if (transferred.sourceGitIssueUrl) {
    const existingRaw = (target.data as Record<string, unknown> | null)?._mergedIssueUrls;
    const existingUrls = Array.isArray(existingRaw)
      ? existingRaw.filter((u): u is string => typeof u === 'string' && u.length > 0)
      : [];
    const mergedUrls = existingUrls.includes(transferred.sourceGitIssueUrl)
      ? existingUrls
      : [...existingUrls, transferred.sourceGitIssueUrl];
    await updateRecordWithoutResult(
      targetRecordId,
      { data: { _mergedIssueUrls: mergedUrls } },
      viewer.userId,
    );
  }

  await updateRecordWithoutResult(
    sourceRecordId,
    { data: { resolution: 'duplicate', duplicateOfId: targetRecordId } },
    viewer.userId,
  );

  let statusTo: string | null = null;
  if (source.statusKey !== 'cancelled') {
    await setStatusClosingChildren(sourceRecordId, 'cancelled', viewer, { resolution: 'duplicate' });
    statusTo = 'cancelled';
  }

  const summaryParts: string[] = [];
  if (transferred.transferredAttachments > 0) summaryParts.push(`вложений: ${transferred.transferredAttachments}`);
  if (transferred.transferredWatchers > 0) summaryParts.push(`участников/наблюдателей: ${transferred.transferredWatchers}`);
  if (transferred.transferredLinks > 0) summaryParts.push(`связей: ${transferred.transferredLinks}`);
  const transferNote = summaryParts.length > 0 ? ` (перенесено — ${summaryParts.join(', ')})` : '';
  const gitNote = transferred.sourceGitIssueUrl ? `, GitLab: ${transferred.sourceGitIssueUrl}` : '';
  const reasonNote = reason ? ` — ${reason}` : '';

  await addComment(
    sourceRecordId,
    `Склеено как дубль задачи #${targetRecordId}${reason ? `: ${reason}` : ''}`,
    viewer.userId,
    { viewer },
  );
  await addComment(
    targetRecordId,
    `Склеен дубль #${sourceRecordId} («${source.title}»)${gitNote}${transferNote}${reasonNote}`,
    viewer.userId,
    { viewer },
  );

  return {
    ok: true,
    recordId: sourceRecordId,
    targetRecordId,
    state: 'duplicate',
    resolution: 'duplicate',
    transferredAttachments: transferred.transferredAttachments,
    transferredWatchers: transferred.transferredWatchers,
    transferredLinks: transferred.transferredLinks,
    sourceGitIssueUrl: transferred.sourceGitIssueUrl,
    statusTo,
  };
}
