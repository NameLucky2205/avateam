import { computed, ref, watch } from 'vue';
import { currentUser, token } from '../auth';
import { req } from '../http';

export interface MirrorSource { id: number; email: string; owner: string; enabled: boolean; lastSyncAt: string | null; }
export interface MailboxMirror extends MirrorSource { sourceId: number; }
export type MirrorFolder = 'inbox' | 'sent' | 'drafts' | 'archive' | 'trash' | 'outbox' | 'spam';
export interface MirrorMessage {
  id: number; folder: string; subject: string; fromName: string | null; fromEmail: string;
  to: { name?: string | null; email: string }[]; date: string; preview: string; unread: boolean;
}
export interface MirrorDetail extends MirrorMessage {
  bodyText: string; bodyHtml: string | null; attachments: { id: number; filename: string; size: number }[];
}
const deadline = { timeoutMs: 15_000, timeoutMessage: 'Просмотр почты долго не отвечает. Повторите загрузку.' };
export interface ImapServerHint { imapHost: string; imapPort: number; useSsl: boolean; }
export interface ConnectMailboxInput {
  ownerId: number; email: string; password: string;
  imapHost?: string; imapPort?: number; useSsl?: boolean;
}
export interface ConnectMailboxResult { mirrorId: number; sourceId: number; created: boolean; }
// Подключение проверяет вход на почтовом сервере — дольше обычного запроса.
const connectDeadline = { timeoutMs: 45_000, timeoutMessage: 'Почтовый сервер долго не отвечает. Проверьте адрес сервера и повторите.' };
export const mirrorApi = {
  sources: () => req<MirrorSource[]>('/api/mail/mirror-sources', undefined, deadline),
  connectHint: (email: string) =>
    req<ImapServerHint | null>(`/api/mail/mirror-connect/hint?${new URLSearchParams({ email })}`, undefined, deadline),
  connect: (input: ConnectMailboxInput) =>
    req<ConnectMailboxResult>('/api/mail/mirror-connect', { method: 'POST', body: JSON.stringify(input) }, connectDeadline),
  list: () => req<MailboxMirror[]>('/api/mail/mirrors', undefined, deadline),
  add: (sourceId: number) => req<{ id: number }>('/api/mail/mirrors', { method: 'POST', body: JSON.stringify({ sourceId }) }, deadline),
  remove: (id: number) => req('/api/mail/mirrors/'+id, { method: 'DELETE' }, deadline),
  messages: (id: number, folder: MirrorFolder, q: string, before?: MirrorMessage, signal?: AbortSignal) => {
    const query = new URLSearchParams({ folder, q });
    if (before) { query.set('beforeDate', before.date); query.set('beforeId',String(before.id)); }
    return req<{ messages: MirrorMessage[]; hasMore: boolean }>(`/api/mail/mirrors/${id}/messages?${query}`, { signal }, deadline);
  },
  message: (id: number, messageId: number, signal?: AbortSignal) =>
    req<MirrorDetail>(`/api/mail/mirrors/${id}/messages/${messageId}`, { signal }, deadline),
  read: (id: number, messageId: number, read: boolean, signal?: AbortSignal) =>
    req(`/api/mail/mirrors/${id}/messages/${messageId}/read`, { method: 'PUT', body: JSON.stringify({ read }), signal }, deadline),
};

const allowed = computed(() => ['owner','admin'].includes(currentUser.value?.role ?? '') && currentUser.value?.isStaff !== false);
const items = ref<MailboxMirror[]>([]);
const activeId = ref<number | null>(null);
const loading = ref(false);
const error = ref('');
let generation = 0;
watch(() => [currentUser.value?.id, currentUser.value?.role, currentUser.value?.isStaff, token.value], () => {
  // Переключение учётки/снятие роли не оставляет чужой просмотр в singleton.
  generation++; items.value=[]; activeId.value=null; error.value=''; loading.value=false;
}, { flush: 'sync' });
async function load(): Promise<void> {
  if (!allowed.value) return;
  const g = ++generation; loading.value=true; error.value='';
  try {
    const next = await mirrorApi.list();
    if (g !== generation) return;
    items.value=next;
    if (!next.some(x => x.id===activeId.value)) activeId.value=null;
  } catch (e) { if (g===generation) error.value=e instanceof Error ? e.message : 'Не удалось загрузить просмотры'; }
  finally { if (g===generation) loading.value=false; }
}
export function useMailboxMirrors() {
  return { allowed, items, activeId, loading, error, load,
    close: () => { activeId.value=null; },
    select: (id: number) => { if (allowed.value && items.value.some(x => x.id===id)) activeId.value=id; },
  };
}
