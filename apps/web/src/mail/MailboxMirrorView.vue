<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { Button } from '@/components/ui/button';
import { confirmAction } from '@/lib/action-help';
import { req } from '../http';
import { mirrorApi, useMailboxMirrors, type MirrorDetail, type MirrorMessage, type MirrorFolder } from './mailbox-mirrors';
import { cleanMailPlainText, cleanMailPreview } from './mail-types';
import { sanitizeMailBody } from './rich-text';
import { t, intlLocale } from '@/i18n';

const { items, activeId, close, load: reloadMirrors } = useMailboxMirrors();
const box = computed(() => items.value.find(x => x.id===activeId.value));
const folder = ref<MirrorFolder>('inbox');
const folders: { key: MirrorFolder; name: string }[] = [
  { key:'inbox',name:t('Входящие') },{ key:'sent',name:t('Отправленные') },{ key:'drafts',name:t('Черновики') },
  { key:'archive',name:t('Архив') },{ key:'spam',name:t('Спам') },{ key:'trash',name:t('Корзина') },{ key:'outbox',name:t('Исходящие') },
];
const q = ref('');
const messages = ref<MirrorMessage[]>([]);
const detail = ref<MirrorDetail | null>(null);
const hasMore = ref(false);
const loading = ref(false);
const reading = ref(false);
const error = ref('');
const body = computed(() => sanitizeMailBody(detail.value?.bodyHtml, { remoteImages:false, cidImages:false }));
let listing: AbortController | undefined;
let opening: AbortController | undefined;
let poll: ReturnType<typeof setInterval> | undefined;
let disposed = false;
function resetReader(): void { opening?.abort(); detail.value=null; reading.value=false; }
async function load(more = false, background = false): Promise<void> {
  const id=activeId.value;
  if (id == null) return;
  listing?.abort(); const c=new AbortController(); listing=c;
  loading.value=true; error.value='';
  if (!more && !background) { messages.value=[]; hasMore.value=false; resetReader(); }
  try {
    const r=await mirrorApi.messages(id,folder.value,q.value,more ? messages.value.at(-1) : undefined,c.signal);
    if (c.signal.aborted || disposed || activeId.value!==id) return;
    messages.value=more ? [...messages.value,...r.messages] : r.messages; hasMore.value=r.hasMore;
  } catch(e) { if (!c.signal.aborted && !disposed) error.value=e instanceof Error ? e.message : t('Не удалось загрузить письма'); }
  finally { if (listing===c && !disposed) loading.value=false; }
}
async function mark(read: boolean, c?: AbortController): Promise<void> {
  const id=activeId.value, message=detail.value;
  if (id==null || !message) return;
  await mirrorApi.read(id,message.id,read,c?.signal);
  if (c?.signal.aborted || disposed || id!==activeId.value || detail.value?.id!==message.id) return;
  detail.value.unread=!read;
  messages.value=messages.value.map(x => x.id===message.id ? { ...x,unread:!read } : x);
}
async function open(message: MirrorMessage): Promise<void> {
  const id=activeId.value;
  if (id==null) return;
  opening?.abort(); const c=new AbortController(); opening=c;
  detail.value=null; reading.value=true; error.value='';
  try {
    const r=await mirrorApi.message(id,message.id,c.signal);
    if (c.signal.aborted || disposed || activeId.value!==id) return;
    detail.value=r;
    if (r.unread) await mark(true,c);
  } catch(e) { if (!c.signal.aborted && !disposed) error.value=e instanceof Error ? e.message : t('Не удалось открыть письмо или сохранить вашу отметку'); }
  finally { if (opening===c && !disposed) reading.value=false; }
}
async function toggleRead(): Promise<void> {
  try { await mark(detail.value?.unread ?? true); }
  catch(e) { error.value=e instanceof Error ? e.message : t('Не удалось сохранить отметку'); }
}
async function remove(): Promise<void> {
  const id=activeId.value;
  if (id==null || !(await confirmAction(t('Убрать ящик из просмотра?'), { effect:t('Исчезнут этот просмотр и ваши отметки прочтения.'),scope:t('Почта владельца останется без изменений.'),undo:t('Ящик можно снова добавить для просмотра.') }))) return;
  try { await mirrorApi.remove(id); close(); await reloadMirrors(); }
  catch(e) { error.value=e instanceof Error ? e.message : t('Не удалось убрать просмотр'); }
}
async function download(a: { id: number; filename: string }): Promise<void> {
  const id=activeId.value, messageId=detail.value?.id;
  if (id==null || messageId==null) return;
  try {
    // Файл идёт отдельным путём с тем же гейтом просмотра. Общий endpoint
    // личных вложений по-прежнему не открывает почту другого сотрудника.
    const blob=await req<Blob>(`/api/mail/mirrors/${id}/messages/${messageId}/attachments/${a.id}/download`,undefined,
      { timeoutMs:30_000, timeoutMessage:t('Не удалось скачать вложение вовремя. Повторите загрузку.') },'blob');
    if (disposed) return;
    const url=URL.createObjectURL(blob), link=document.createElement('a');
    link.href=url; link.download=a.filename; link.click(); setTimeout(() => URL.revokeObjectURL(url),1000);
  } catch(e) { if (!disposed) error.value=e instanceof Error ? e.message : t('Не удалось скачать вложение'); }
}
watch(activeId, () => { q.value=''; folder.value='inbox'; void load(); });
watch(folder, () => { void load(); });
onMounted(() => {
  void load();
  // Читаем уже принятые платформой письма; IMAP-подключение остаётся одним.
  poll=setInterval(() => {
    if (!loading.value && !reading.value && !document.hidden) { void load(false,true); void reloadMirrors(); }
  },60_000);
});
onBeforeUnmount(() => { disposed=true; listing?.abort(); opening?.abort(); clearInterval(poll); });
</script>

<template>
  <section :aria-label="t('Независимый просмотр почтового ящика')" class="flex h-full min-h-0 flex-col gap-3">
    <header class="space-y-1 rounded-xl border border-border p-3">
      <div class="flex flex-wrap items-center gap-2"><h2 class="font-semibold">{{ box?.email }} {{ t('· просмотр') }}</h2><Button size="sm" variant="ghost" @click="close()">{{ t('К моей почте') }}</Button><Button size="sm" variant="ghost" @click="remove()">{{ t('Убрать из просмотра') }}</Button></div>
      <p class="text-sm text-muted-foreground">{{ t('Владелец:') }} {{ box?.owner }}{{ t('. Ваше прочтение не меняет его отметки. Отправка и изменение исходных писем недоступны.') }}</p>
      <p class="text-xs text-muted-foreground">{{ t('Показываются письма, уже принятые платформой. Последний приём:') }} {{ box?.lastSyncAt ? new Date(box.lastSyncAt).toLocaleString(intlLocale()) : t('ещё не выполнялся') }}. {{ box?.enabled ? '' : t('Приём владельца отключён.') }}</p>
    </header>
    <div class="flex flex-wrap gap-1" :aria-label="t('Папки просмотра')"><Button v-for="f in folders" :key="f.key" size="sm" :variant="folder===f.key ? 'default' : 'outline'" @click="folder=f.key">{{ f.name }}</Button></div>
    <form class="flex gap-2" @submit.prevent="load()"><input v-model="q" :aria-label="t('Поиск в просматриваемом ящике')" class="min-w-0 flex-1 rounded border border-border bg-background p-2 text-sm" maxlength="200" :placeholder="t('Тема, отправитель или текст')" /><Button type="submit" variant="outline" :disabled="loading">{{ t('Найти / обновить') }}</Button></form>
    <p v-if="error" role="alert" class="text-sm text-destructive">{{ error }}</p>
    <div class="grid min-h-0 flex-1 grid-cols-1 gap-3 overflow-auto lg:grid-cols-2">
      <div class="min-w-0 space-y-1 overflow-auto rounded-xl border border-border p-2">
        <p v-if="loading" role="status" class="p-2 text-sm">{{ t('Загружаем письма…') }}</p>
        <p v-else-if="!messages.length && !error" class="p-2 text-sm text-muted-foreground">{{ t('В этой папке нет писем по выбранному поиску.') }}</p>
        <Button
          v-for="m in messages"
          :key="m.id"
          type="button"
          variant="ghost"
          :selected="detail?.id===m.id"
          class="h-auto w-full min-w-0 flex-col items-stretch justify-start gap-1 p-3 text-left font-normal whitespace-normal focus-visible:focus-ring-inset"
          :class="m.unread ? 'font-semibold' : ''"
          @click="open(m)"
        >
          <span class="block truncate text-xs">{{ m.unread ? '● ' : '' }}{{ m.fromName || m.fromEmail }} · {{ new Date(m.date).toLocaleString(intlLocale()) }}</span><span class="block truncate text-sm">{{ m.subject || t('(Без темы)') }}</span><span class="block truncate text-xs font-normal text-muted-foreground">{{ cleanMailPreview(m.preview) }}</span>
        </Button>
        <Button v-if="hasMore" variant="outline" :disabled="loading" class="w-full" @click="load(true)">{{ t('Показать ещё') }}</Button>
      </div>
      <article class="min-w-0 space-y-3 overflow-auto rounded-xl border border-border p-4">
        <p v-if="reading" role="status" class="text-sm">{{ t('Открываем письмо…') }}</p>
        <template v-if="detail"><h3 class="break-words font-semibold">{{ detail.subject || t('(Без темы)') }}</h3><p class="break-words text-xs text-muted-foreground">{{ t('От:') }} {{ detail.fromName }} &lt;{{ detail.fromEmail }}&gt;<br />{{ t('Кому:') }} {{ detail.to.map(x => x.email).join(', ') }}</p>
          <Button variant="outline" size="sm" :disabled="reading" @click="toggleRead()">{{ detail.unread ? t('Прочитано у меня') : t('Не прочитано у меня') }}</Button>
          <p v-if="body.blockedRemote" class="text-xs text-muted-foreground">{{ t('Внешние картинки отключены, чтобы не сообщать отправителю об открытии.') }}</p>
          <!-- Используем общую санитизацию почты, без внешних и cid-картинок. -->
          <!-- eslint-disable-next-line vue/no-v-html -->
          <div v-if="body.html" class="prose prose-sm max-w-none overflow-auto dark:prose-invert" v-html="body.html" />
          <pre v-else class="whitespace-pre-wrap break-words font-sans text-sm">{{ cleanMailPlainText(detail.bodyText) }}</pre>
          <div v-if="detail.attachments.length" class="space-y-1 border-t border-border pt-2"><p class="text-xs font-medium">{{ t('Вложения') }}</p><Button v-for="a in detail.attachments" :key="a.id" type="button" variant="link" size="xs" class="flex h-auto max-w-full justify-start p-0 text-sm font-normal underline focus-visible:focus-ring-inset" @click="download(a)"><span class="truncate">{{ a.filename }}</span></Button></div>
        </template>
        <p v-else-if="!reading" class="text-sm text-muted-foreground">{{ t('Выберите письмо для независимого просмотра.') }}</p>
      </article>
    </div>
  </section>
</template>
