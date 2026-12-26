/**
 * Вложения окна письма: загрузка файла к черновику и удаление.
 *
 * Было (аудит почты 16.10.2026): «Прикрепить файл» только рисовал файл в окне,
 * на сервер он не уходил — письмо получали без вложения.
 *
 * Стало: файл сразу загружается к черновику письма (черновик создаётся, если
 * его ещё нет); отправка превращает этот черновик в письмо, и вложения уходят
 * с ним. Пока файл грузится, отправить письмо нельзя — иначе ушло бы без него.
 */
import { computed, ref, type ComputedRef, type Ref } from 'vue';
import { api, type MailAttachment } from '../api';
import { attachmentProblem } from './compose-limits';
import { t } from '@/i18n';

export interface ComposeAttachmentItem {
  /** Ключ в списке: id вложения на сервере или временный, пока файл грузится. */
  readonly key: string;
  readonly id: number | null;
  readonly name: string;
  readonly size: number;
  readonly uploading: boolean;
}

function fromServer(a: MailAttachment): ComposeAttachmentItem {
  return { key: `att-${a.id}`, id: a.id, name: a.filename, size: a.size, uploading: false };
}

export interface ComposeAttachments {
  items: Ref<readonly ComposeAttachmentItem[]>;
  uploading: ComputedRef<boolean>;
  /** Показать вложения, уже лежащие у черновика (открыли черновик, пересылка). */
  reset: (list: readonly MailAttachment[]) => void;
  add: (files: readonly File[]) => Promise<void>;
  remove: (item: ComposeAttachmentItem) => Promise<void>;
}

/**
 * ensureDraft — вернуть id черновика письма, при необходимости сохранив его.
 * onError — показать человеку, что пошло не так (тост).
 */
export function useComposeAttachments(
  ensureDraft: () => Promise<number>,
  onError: (message: string) => void,
): ComposeAttachments {
  const items = ref<readonly ComposeAttachmentItem[]>([]);
  const uploading = computed(() => items.value.some((i) => i.uploading));
  let seq = 0;

  function reset(list: readonly MailAttachment[]): void {
    items.value = list.map(fromServer);
  }

  async function uploadOne(file: File, draftId: number): Promise<void> {
    const key = `up-${Date.now()}-${seq++}`;
    items.value = [...items.value, { key, id: null, name: file.name, size: file.size, uploading: true }];
    try {
      const saved = await api.mail.uploadDraftAttachment(draftId, file);
      items.value = items.value.map((i) => (i.key === key ? fromServer(saved) : i));
    } catch (e) {
      items.value = items.value.filter((i) => i.key !== key);
      onError(`«${file.name}»: ${e instanceof Error ? e.message : t('не удалось приложить файл')}`);
    }
  }

  async function add(files: readonly File[]): Promise<void> {
    if (files.length === 0) return;
    let bytes = items.value.reduce((sum, i) => sum + i.size, 0);
    const accepted: File[] = [];
    for (const f of files) {
      const problem = attachmentProblem(bytes, f);
      if (problem) { onError(`«${f.name}»: ${problem}`); continue; }
      bytes += f.size;
      accepted.push(f);
    }
    if (accepted.length === 0) return;
    let draftId: number;
    try {
      draftId = await ensureDraft();
    } catch (e) {
      onError(e instanceof Error ? e.message : t('Не удалось сохранить черновик для вложений'));
      return;
    }
    // По одному: сервер проверяет общий размер письма, параллельные загрузки
    // всё равно встали бы друг за другом на блокировке черновика.
    for (const f of accepted) await uploadOne(f, draftId);
  }

  async function remove(item: ComposeAttachmentItem): Promise<void> {
    if (item.uploading || item.id == null) return;
    const before = items.value;
    items.value = before.filter((i) => i.key !== item.key);
    try {
      await api.mail.removeDraftAttachment(await ensureDraft(), item.id);
    } catch (e) {
      items.value = before;
      onError(e instanceof Error ? e.message : t('Не удалось убрать вложение'));
    }
  }

  return { items, uploading, reset, add, remove };
}
