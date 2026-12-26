<script setup lang="ts">
// Подключить ящик сотрудника, которого в ERP ещё нет, и сразу его смотреть.
// Ящик заводится на сотрудника — письма ложатся в его почту, а не в вашу.
// IMAP-сервер подставляется по домену (у подключённого ящика того же домена);
// для незнакомого домена форма просит указать сервер.
import { computed, onMounted, ref } from 'vue';
import { api, type Person } from '../api';
import { Button } from '@/components/ui/button';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { mirrorApi, type ConnectMailboxResult, type ImapServerHint } from './mailbox-mirrors';
import { t } from '@/i18n';

const emit = defineEmits<{
  (e: 'connected', result: ConnectMailboxResult): void;
  (e: 'cancel'): void;
}>();

const people = ref<Person[]>([]);
const ownerId = ref('');
const NO_OWNER = '__none__';
function onOwnerChange(v: unknown): void {
  if (typeof v === 'string') ownerId.value = v === NO_OWNER ? '' : v;
}
const email = ref('');
const password = ref('');
const hint = ref<ImapServerHint | null>(null);
const hintFor = ref('');
const imapHost = ref('');
const imapPort = ref(993);
const useSsl = ref(true);
const busy = ref(false);
const error = ref('');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const emailValid = computed(() => EMAIL_RE.test(email.value.trim()));
/** Сервер нужно ввести, когда по домену подсказки нет. */
const needServer = computed(() => emailValid.value && hintFor.value === email.value.trim() && !hint.value);
const canSubmit = computed(() => !busy.value && !!ownerId.value && emailValid.value && !!password.value
  && (!needServer.value || !!imapHost.value.trim()));

// Сотрудники-люди: агенты и учётки-группы своей почты не имеют.
const staff = computed(() => people.value.filter((p) => p.kind !== 'agent' && p.type !== 'group' && p.status !== 'blocked'));

onMounted(async () => {
  try { people.value = await api.users(); }
  catch (e) { error.value = e instanceof Error ? e.message : t('Не удалось загрузить сотрудников'); }
});

async function loadHint(): Promise<void> {
  const value = email.value.trim();
  if (!EMAIL_RE.test(value) || value === hintFor.value) return;
  try {
    const found = await mirrorApi.connectHint(value);
    if (email.value.trim() !== value) return;
    hint.value = found; hintFor.value = value;
  } catch {
    // Без подсказки сервер введут руками — подключение от этого не ломается.
    hint.value = null; hintFor.value = value;
  }
}

async function submit(): Promise<void> {
  if (!canSubmit.value) return;
  // Нажали «Подключить», не уйдя из поля адреса: подсказку сервера ещё не
  // спросили. Для незнакомого домена сначала показываем поля сервера.
  await loadHint();
  if (needServer.value && !imapHost.value.trim()) return;
  busy.value = true; error.value = '';
  try {
    const result = await mirrorApi.connect({
      ownerId: Number(ownerId.value), email: email.value.trim(), password: password.value,
      ...(needServer.value ? { imapHost: imapHost.value.trim(), imapPort: Number(imapPort.value) || 993, useSsl: useSsl.value } : {}),
    });
    password.value = '';
    emit('connected', result);
  } catch (e) {
    error.value = e instanceof Error ? e.message : t('Не удалось подключить ящик');
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <form class="space-y-2 border-t border-border pt-2" :aria-label="t('Подключить ящик сотрудника')" @submit.prevent="submit()">
    <p class="text-xs text-muted-foreground"> {{ t('Ящик подключится сотруднику — письма появятся в его почте. Пароль хранится зашифрованным.') }} </p>
    <div class="space-y-1 text-xs">
      <span>{{ t('Чей ящик') }}</span>
      <Select :model-value="ownerId || NO_OWNER" :disabled="busy" @update:model-value="onOwnerChange">
        <SelectTrigger class="h-8 w-full text-xs" :aria-label="t('Чей ящик')">
          <SelectValue :placeholder="t('Выберите сотрудника')" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem :value="NO_OWNER">{{ t('Выберите сотрудника') }}</SelectItem>
          <SelectItem v-for="p in staff" :key="p.id" :value="String(p.id)">{{ p.name.trim() || p.login }}</SelectItem>
        </SelectContent>
      </Select>
    </div>
    <label class="block text-xs">{{ t('Адрес') }} <input v-model="email" type="email" class="mt-1 w-full rounded border border-border bg-background p-1.5"
        placeholder="name@example.com" autocomplete="off" :disabled="busy" @blur="loadHint()" />
    </label>
    <label class="block text-xs">{{ t('Пароль от ящика') }} <input v-model="password" type="password" class="mt-1 w-full rounded border border-border bg-background p-1.5"
        autocomplete="new-password" :disabled="busy" />
    </label>
    <p v-if="hint && hintFor === email.trim()" class="text-xs text-muted-foreground"> {{ t('Сервер:') }} {{ hint.imapHost }}:{{ hint.imapPort }}{{ hint.useSsl ? ', SSL' : '' }} {{ t('— как у других ящиков домена.') }} </p>
    <template v-if="needServer">
      <p class="text-xs text-muted-foreground">{{ t('Ящиков этого домена в ERP ещё нет — укажите IMAP-сервер.') }}</p>
      <label class="block text-xs">{{ t('IMAP-сервер') }} <input v-model="imapHost" class="mt-1 w-full rounded border border-border bg-background p-1.5" placeholder="imap.example.ru" :disabled="busy" />
      </label>
      <div class="flex items-end gap-2">
        <label class="block w-24 text-xs">{{ t('Порт') }} <input v-model.number="imapPort" type="number" min="1" max="65535" class="mt-1 w-full rounded border border-border bg-background p-1.5" :disabled="busy" />
        </label>
        <label class="flex items-center gap-1.5 pb-1.5 text-xs"><input v-model="useSsl" type="checkbox" :disabled="busy" /> SSL</label>
      </div>
    </template>
    <p v-if="busy" class="text-xs" role="status">{{ t('Проверяем вход на почтовом сервере…') }}</p>
    <p v-if="error" class="text-xs text-destructive" role="alert">{{ error }}</p>
    <div class="flex gap-1">
      <Button size="sm" type="submit" :disabled="!canSubmit">{{ t('Подключить и смотреть') }}</Button>
      <Button size="sm" variant="ghost" type="button" :disabled="busy" @click="emit('cancel')">{{ t('Отмена') }}</Button>
    </div>
  </form>
</template>
