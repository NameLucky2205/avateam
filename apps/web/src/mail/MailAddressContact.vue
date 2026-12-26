<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { api, type MailAddress } from '../api';
import { token } from '../auth';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Loader2, UserRound, X } from '@/components/icons';
import { t } from '@/i18n';

const props = defineProps<{ address: MailAddress }>();
const emit = defineEmits<{
  (e:'openContact',id:number):void;
  (e:'saved'):void;
}>();
const open = ref(false);
const loading = ref(false);
const saving = ref(false);
const ready = ref(false);
const error = ref('');
const contacts = ref<{ id:number;name:string }[]>([]);
const canCreate = ref(false);
const name = ref('');
const email = computed(() => props.address.email.trim().toLowerCase());
const label = computed(() => contacts.value.length===1 ? contacts.value[0]!.name : props.address.name || props.address.email);
let generation = 0;

async function load(): Promise<void> {
  const request = ++generation;
  contacts.value=[];
  ready.value=false;
  error.value='';
  name.value=(props.address.name || props.address.email).slice(0,200);
  loading.value=true;
  try {
    const result = await api.mail.contactsByAddress(email.value);
    if (request!==generation) return;
    contacts.value=result.contacts;
    canCreate.value=result.canCreate;
    ready.value=true;
  } catch (e) {
    if (request===generation) error.value=e instanceof Error ? e.message : t('Не удалось проверить контакт. Повторите попытку.');
  } finally {
    if (request===generation) loading.value=false;
  }
}
watch([email,token],() => { void load(); },{ immediate:true });
watch(open,value => { if (value && !saving.value) void load(); });

async function save(): Promise<void> {
  if (saving.value || !ready.value || !canCreate.value || !name.value.trim()) return;
  const request = generation;
  saving.value=true;
  error.value='';
  try {
    const result = await api.mail.contactFromAddress({ email:email.value,name:name.value.trim() });
    if (request!==generation) return;
    contacts.value=result.contacts;
    emit('saved');
  } catch (e) {
    if (request===generation) error.value=e instanceof Error ? e.message : t('Не удалось добавить контакт. Повторите попытку.');
  } finally {
    saving.value=false;
  }
}
function openContact(id:number): void { open.value=false;emit('openContact',id); }
</script>

<template>
  <Popover v-model:open="open" :modal="true">
    <PopoverTrigger as-child>
      <Button type="button" variant="ghost" size="xs" class="h-auto max-w-full items-baseline justify-start gap-1 rounded px-0.5 py-0 text-left font-normal whitespace-normal hover:bg-transparent hover:text-primary hover:underline active:bg-transparent motion-safe:active:translate-y-0 [&_svg:not(.v5b-glass-icon)]:size-3" :title="address.email">
        <UserRound v-if="contacts.length" class="size-3 shrink-0 self-center text-primary" :aria-label="t('Сохранённый контакт')" />
        <span class="break-all">{{ label }}</span>
        <span v-if="label !== address.email" class="break-all text-xs text-muted-foreground">&lt;{{ address.email }}&gt;</span>
      </Button>
    </PopoverTrigger>
    <PopoverContent class="w-80 max-w-[calc(100vw-2rem)]" align="start" :aria-label="t('Контакт {v0}', { v0: address.email })">
      <div class="flex items-start gap-2">
        <p class="min-w-0 flex-1 break-all text-sm font-medium">{{ address.email }}</p>
        <Button type="button" variant="ghost" size="icon-xs" class="size-6 shrink-0 text-muted-foreground hover:text-foreground" :aria-label="t('Закрыть контакт')" @click="open=false"><X class="size-4" /></Button>
      </div>
      <p v-if="loading" class="mt-3 flex items-center gap-2 text-sm text-muted-foreground"><Loader2 class="size-4 animate-spin" /> {{ t('Проверяем контакт…') }}</p>
      <p v-if="error" role="alert" class="mt-3 text-sm text-destructive">{{ error }}</p>
      <Button v-if="!loading && !ready" class="mt-3" variant="outline" size="sm" @click="load">{{ t('Повторить') }}</Button>
      <template v-if="ready && contacts.length">
        <p class="mt-3 text-xs text-muted-foreground">{{ t('Контакты с этим адресом') }}</p>
        <Button v-for="contact in contacts" :key="contact.id" type="button" variant="outline" size="sm" class="mt-2 h-auto min-w-0 w-full justify-start gap-2 p-2 text-left text-sm font-normal whitespace-normal" @click="openContact(contact.id)">
          <UserRound class="size-4 shrink-0" /><span>{{ contact.name }} {{ t('· открыть контакт') }}</span>
        </Button>
      </template>
      <form v-else-if="ready && canCreate" class="mt-3 space-y-3" @submit.prevent="save">
        <label class="block text-sm">{{ t('Имя контакта') }}<Input v-model="name" class="mt-1" required maxlength="200" :disabled="saving" /></label>
        <p class="text-xs text-muted-foreground">{{ t('Адрес сохранится в справочнике контактов. Компания не обязательна.') }}</p>
        <Button type="submit" size="sm" :disabled="saving || !name.trim()"><Loader2 v-if="saving" class="mr-1.5 size-4 animate-spin" />{{ t('Добавить в контакты') }}</Button>
      </form>
      <p v-else-if="ready" class="mt-3 text-sm text-muted-foreground">{{ t('Контакт не найден. У вас нет права добавлять контакты.') }}</p>
    </PopoverContent>
  </Popover>
</template>
