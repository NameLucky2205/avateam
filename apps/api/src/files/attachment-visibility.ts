import type { Viewer } from '../records.js';
type AttachmentViewer = Pick<Viewer, 'userId'> & { isStaff?: boolean };
export interface AttachmentVisibility { isHidden?: boolean; isDraft?: boolean; uploadedBy?: number | null }
export interface AttachmentReadOptions { includeDrafts?: boolean }

export function canReadAttachment(
  attachment: AttachmentVisibility,
  viewer: AttachmentViewer,
  options: AttachmentReadOptions = {},
): boolean {
  if (attachment.isDraft) {
    if (options.includeDrafts === false) return false;
    return attachment.uploadedBy === viewer.userId;
  }
  return !attachment.isHidden || viewer.isStaff === true;
}

/** Применяется ко всем выдачам метаданных/байтов, в том числе по SHA и при экспорте. */
export function attachmentReadSql(
  viewer: AttachmentViewer,
  params: unknown[],
  alias = 'a',
  options: AttachmentReadOptions = {},
): string {
  if (alias && !/^[a-z_][a-z0-9_]*$/i.test(alias)) throw new Error('Некорректный псевдоним вложений');
  const prefix = alias ? `${alias}.` : '';
  if (options.includeDrafts === false) {
    const staff = params.push(viewer.isStaff === true);
    return ` AND (NOT ${prefix}is_draft AND (NOT ${prefix}is_hidden OR $${staff}::boolean))`;
  }
  const userId = params.push(viewer.userId);
  const staff = params.push(viewer.isStaff === true);
  return ` AND ((${prefix}is_draft AND ${prefix}uploaded_by=$${userId})
    OR (NOT ${prefix}is_draft AND (NOT ${prefix}is_hidden OR $${staff}::boolean)))`;
}
