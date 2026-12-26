<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { currentUser, token } from '../auth';
import { hasCapability } from '../edition';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ChevronDown, Eye, Plus, X } from '@/components/icons';
import { mirrorApi, useMailboxMirrors, type ConnectMailboxResult, type MirrorSource } from './mailbox-mirrors';
import { readMirrorsOpen, writeMirrorsOpen } from './mirrors-panel';
import MailboxConnectForm from './MailboxConnectForm.vue';
import { t } from '@/i18n';

const { allowed, items, activeId, loading, error, load, select, close } = useMailboxMirrors();
const showMirrors = computed(() => allowed.value && hasCapability('mail.admin_mirror'));
const emit = defineEmits<{ select: [] }>();
const open = ref(readMirrorsOpen(localStorage));
function toggleOpen(): void {
  open.value = !open.value;
  writeMirrorsOpen(localStorage, open.value);
}
const adding = ref(false);
const sources = ref<MirrorSource[]>([]);
const sourceId = ref('');
const NO_SOURCE = '__none__';
function onSourceChange(v: unknown): void {
  if (typeof v === 'string') sourceId.value = v === NO_SOURCE ? '' : v;
}
const search = ref('');
const busy = ref(false);
const addError = ref('');
// Ящика нет в списке подключённых — администратор подключает его сам.
const connecting = ref(false);
const notice = ref('');
let generation=0;
watch(() => [currentUser.value?.id, currentUser.value?.role, token.value], () => {
  generation++; sources.value=[]; adding.value=false; sourceId.value=''; addError.value=''; busy.value=false;
  connecting.value=false; notice.value='';
});
const choices = computed(() => sources.value.filter(x => !items.value.some(m => m.sourceId===x.id)
  && `${x.email} ${x.owner}`.toLowerCase().includes(search.value.toLowerCase())));
async function openAdd(): Promise<void> {
  const g=++generation;
  connecting.value=false; notice.value='';
  adding.value=true; busy.value=true; addError.value=''; sourceId.value='';
  try { const next=await mirrorApi.sources(); if (g===generation) sources.value=next; }
  catch(e) { if (g===generation) addError.value=e instanceof Error ? e.message : t('Не удалось загрузить ящики'); }
  finally { if (g===generation) busy.value=false; }
}
async function add(): Promise<void> {
  if (!sourceId.value || busy.value) return;
  const g=generation; busy.value=true; addError.value='';
  try {
    const added = await mirrorApi.add(Number(sourceId.value));
    if (g!==generation) return;
    await load();
    if (error.value) throw new Error(error.value);
    select(added.id); adding.value=false;
  } catch(e) { if (g===generation) addError.value=e instanceof Error ? e.message : t('Не удалось добавить просмотр'); }
  finally { if (g===generation) busy.value=false; }
}
async function onConnected(result: ConnectMailboxResult): Promise<void> {
  connecting.value=false; adding.value=false;
  notice.value = result.created
    ? t('Ящик подключён. Письма появятся после первого приёма — обычно в течение минуты.')
    : t('Этот ящик уже был подключён — добавлен просмотр.');
  await load();
  select(result.mirrorId);
}
onMounted(() => { if (showMirrors.value) void load(); });
watch(showMirrors, (visible) => {
  if (visible) void load();
  else close();
});
</script>

<template>
  <section v-if="showMirrors" :aria-label="t('Просмотр ящиков администратором')" class="space-y-1.5 rounded-xl border border-border p-1.5">
    <Button type="button" variant="ghost" size="xs" class="h-auto min-h-6 w-full justify-start gap-1.5 px-1 py-0.5 text-left text-muted-foreground hover:text-foreground"
      :aria-expanded="open" aria-controls="mailbox-mirrors-body" @click="toggleOpen()">
      <Eye class="size-4 shrink-0" /><span class="min-w-0 flex-1 truncate">{{ t('Просмотр ящиков') }}</span>
      <span v-if="!open && items.length" class="tabular-nums">{{ items.length }}</span>
      <ChevronDown class="size-4 shrink-0 transition-transform" :class="open ? 'rotate-180' : ''" />
    </Button>
    <!-- Свёрнутый блок не прячет выход из чужого ящика. -->
    <Button v-if="!open && activeId !== null" variant="ghost" size="sm" class="w-full justify-start" @click="close(); emit('select')"><X class="size-3.5" /> {{ t('К моей почте') }}</Button>
    <!-- Ошибка загрузки видна и в свёрнутом блоке: иначе список молча пуст. -->
    <div v-if="error" class="text-xs text-destructive" role="alert">{{ error }} <Button type="button" variant="link" size="xs" class="h-auto p-0 text-destructive underline" @click="load()">{{ t('Повторить') }}</Button></div>
    <div v-show="open" id="mailbox-mirrors-body" class="space-y-2">
    <p class="text-xs text-muted-foreground">{{ t('Ваши отметки прочтения не меняют почту владельца.') }}</p>
    <Button
      v-for="box in items"
      :key="box.id"
      type="button"
      variant="ghost"
      size="sm"
      :selected="activeId===box.id"
      class="h-auto w-full min-w-0 flex-col items-stretch justify-start gap-0 px-2 py-1.5 text-left text-sm font-normal"
      @click="select(box.id); emit('select')"
    >
      <span class="block truncate">{{ box.email }}</span><span class="block truncate text-xs text-muted-foreground">{{ box.owner }}</span>
    </Button>
    <p v-if="loading" class="text-xs" role="status">{{ t('Загружаем просмотры…') }}</p>
    <Button v-if="activeId !== null" variant="ghost" size="sm" class="w-full justify-start" @click="close(); emit('select')"><X class="size-3.5" /> {{ t('К моей почте') }}</Button>
    <Button variant="outline" size="sm" class="h-auto min-h-8 w-full min-w-0 justify-start whitespace-normal py-1.5 text-left" :aria-label="t('Добавить ящик для просмотра')" :disabled="busy" @click="openAdd()"><Plus class="size-3.5" /><span class="min-w-0">{{ t('Добавить ящик') }}</span></Button>
    <form v-if="adding" class="space-y-2 border-t border-border pt-2" @submit.prevent="add()">
      <label class="block text-xs">{{ t('Найти подключённый ящик') }}<input v-model="search" class="mt-1 w-full rounded border border-border bg-background p-1.5" :placeholder="t('Адрес или владелец')" /></label>
      <div class="space-y-1 text-xs">
        <span>{{ t('Ящик') }}</span>
        <Select :model-value="sourceId || NO_SOURCE" :disabled="busy" @update:model-value="onSourceChange">
          <SelectTrigger class="h-8 w-full text-xs" :aria-label="t('Ящик для просмотра')">
            <SelectValue :placeholder="t('Выберите ящик')" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem :value="NO_SOURCE">{{ t('Выберите ящик') }}</SelectItem>
            <SelectItem v-for="s in choices" :key="s.id" :value="String(s.id)">{{ s.email }} — {{ s.owner }}</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <p v-if="!busy && !choices.length && !addError" class="text-xs text-muted-foreground">{{ t('Нет подходящих ящиков: проверьте поиск или уже добавленные просмотры.') }}</p>
      <p v-if="addError" class="text-xs text-destructive" role="alert">{{ addError }}</p>
      <div class="flex gap-1"><Button size="sm" type="submit" :disabled="busy || !sourceId">{{ t('Добавить') }}</Button><Button size="sm" variant="ghost" type="button" :disabled="busy" @click="adding=false">{{ t('Отмена') }}</Button></div>
      <Button type="button" variant="link" size="xs" class="h-auto min-w-0 whitespace-normal p-0 text-left font-normal underline" :disabled="busy" @click="adding=false; connecting=true">{{ t('Ящика нет в списке — подключить') }}</Button>
    </form>
    <MailboxConnectForm v-if="connecting" @connected="onConnected" @cancel="connecting=false" />
    <p v-if="notice" class="text-xs text-muted-foreground" role="status">{{ notice }}</p>
    </div>
  </section>
</template>
