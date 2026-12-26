<script setup lang="ts">
/**
 * Быстро оформить контакт из обращения: имя и организация.
 *
 * Было: звонок с незнакомого номера заводит контакт, названный номером, без
 * организации; чтобы привязать его к контрагенту, нужно открыть вкладку
 * «Связи» или карточку контакта. Стало: два поля прямо в обращении.
 * Организация, указанная у человека, переходит во все его открытые обращения
 * и пересчитывает уровень SLA — это делает сервер (helpdesk/client.ts).
 *
 * Организации может не быть в справочнике: «Нет в списке — создать» заводит её
 * тут же по названию и ИНН. Совпадение по названию или ИНН показывается до
 * создания — чтобы не плодить дубли, как в обычной форме контрагента.
 */
import { computed, ref, watch } from 'vue';
import { api } from '../api';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import CounterpartyPicker from './CounterpartyPicker.vue';
import { looksLikePhone, newOrganizationBody, newOrganizationError, quickContactPatch } from './quick-contact';
import { useCreateDuplicates } from './use-create-duplicates';
import { t } from '@/i18n';

const props = defineProps<{ contactId: number; contactTitle: string | null }>();
const emit = defineEmits<{ saved: [] }>();

const name = ref('');
const counterpartyId = ref<number | null>(null);
const saving = ref(false);
const error = ref('');
const phoneTitle = computed(() => looksLikePhone(props.contactTitle));
const patch = computed(() => quickContactPatch({ currentTitle: props.contactTitle, name: name.value, counterpartyId: counterpartyId.value }));

// Новая организация, которой нет в справочнике.
const creating = ref(false);
const orgTitle = ref('');
const orgInn = ref('');
const orgError = computed(() => (creating.value ? newOrganizationError({ title: orgTitle.value, inn: orgInn.value }) : null));
const duplicates = useCreateDuplicates({ enabled: () => creating.value, typeKey: () => 'counterparty', title: () => orgTitle.value, inn: () => orgInn.value });
const canSave = computed(() => (creating.value ? !orgError.value : Boolean(patch.value)));

function startCreating(): void { creating.value = true; counterpartyId.value = null; error.value = ''; }
function stopCreating(): void { creating.value = false; orgTitle.value = ''; orgInn.value = ''; error.value = ''; }
/** Название выбранной не из поиска организации: выбор должен читаться именем, а не номером. */
const pickedTitle = ref<string | null>(null);
/** Нашлась такая же — берём её, а не создаём вторую. */
function useExisting(id: number, title: string | null): void { stopCreating(); pickedTitle.value = title; counterpartyId.value = id; }

// Другое обращение — другая форма: чужое имя и организация не должны остаться в полях.
watch(() => props.contactId, () => { name.value = ''; counterpartyId.value = null; error.value = ''; saving.value = false; stopCreating(); });

async function save(): Promise<void> {
  if (!canSave.value || saving.value) return;
  const contact = props.contactId;
  saving.value = true; error.value = '';
  let createdId: number | null = null;
  try {
    if (creating.value) {
      // Проверка дублей могла ещё не ответить: «Сохранить», нажатое сразу после ввода, не должно её обойти.
      const hits = await duplicates.settle();
      if (contact !== props.contactId) return;
      if (hits.length && !duplicates.acknowledged.value) { error.value = t('Такая организация уже есть — выберите её из списка ниже или подтвердите создание новой'); return; }
      createdId = (await api.createRecord(newOrganizationBody({ title: orgTitle.value, inn: orgInn.value }))).id;
    }
    const body = createdId != null
      ? quickContactPatch({ currentTitle: props.contactTitle, name: name.value, counterpartyId: createdId })
      : patch.value;
    if (body) await api.updateRecord(contact, body);
    if (contact !== props.contactId) return;
    name.value = ''; counterpartyId.value = null; stopCreating();
    emit('saved');
  } catch (e) {
    if (contact !== props.contactId) return;
    const reason = e instanceof Error ? e.message : t('Не удалось сохранить контакт');
    // Организация создана, а привязать не вышло: не создаём вторую при повторе — выбираем созданную.
    if (createdId != null) { useExisting(createdId, orgTitle.value.trim() || null); error.value = t('Организация №{v0} создана, но не привязана: {v1}. Нажмите «Сохранить» ещё раз.', { v0: createdId, v1: reason }); } else error.value = reason;
  } finally {
    if (contact === props.contactId) saving.value = false;
  }
}
</script>

<template>
  <form class="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-start" data-test="quick-contact" @submit.prevent="save">
    <label class="grid gap-1 text-xs text-muted-foreground">
      {{ phoneTitle ? t('Имя клиента (сейчас вместо имени номер)') : t('Имя клиента') }}
      <Input v-model="name" :placeholder="phoneTitle ? t('Как зовут клиента') : (contactTitle ?? '')" maxlength="200" data-test="quick-contact-name" />
    </label>
    <div class="grid gap-1 text-xs text-muted-foreground">
      <span class="flex items-center justify-between gap-2">
        {{ creating ? t('Новая организация') : t('Организация клиента') }}
        <Button
          v-if="!creating"
          type="button"
          variant="link"
          size="xs"
          class="h-auto p-0 text-xs font-normal"
          data-test="quick-contact-new-org"
          @click="startCreating"
        >{{ t('Нет в списке — создать') }}</Button>
        <Button
          v-else
          type="button"
          variant="link"
          size="xs"
          class="h-auto p-0 text-xs font-normal"
          data-test="quick-contact-pick-org"
          @click="stopCreating"
        >{{ t('Выбрать из списка') }}</Button>
      </span>
      <CounterpartyPicker v-if="!creating" v-model="counterpartyId" :title="pickedTitle" />
      <template v-else>
        <Input v-model="orgTitle" :placeholder="t('Название организации или ИП')" maxlength="300" :aria-label="t('Название новой организации')" data-test="quick-contact-org-title" />
        <Input v-model="orgInn" :placeholder="t('ИНН (необязательно)')" inputmode="numeric" maxlength="12" :aria-label="t('ИНН новой организации')" data-test="quick-contact-org-inn" />
        <p v-if="orgError && (orgTitle || orgInn)" class="text-destructive" data-test="quick-contact-org-error">{{ orgError }}</p>
        <div v-if="duplicates.hits.value.length" class="rounded-md border border-status-warning-border bg-status-warning-bg p-2 text-status-warning-fg" data-test="quick-contact-duplicates">
          <p>{{ t('Похожая организация уже есть — выберите её, чтобы не завести вторую:') }}</p>
          <Button
            v-for="hit in duplicates.hits.value" :key="hit.id"
            type="button"
            variant="ghost"
            size="sm"
            class="mt-1 block h-auto w-full justify-start whitespace-normal rounded px-2 py-1 text-left text-sm font-normal text-foreground hover:bg-background"
            :data-test="`quick-contact-duplicate-${hit.id}`"
            @click="useExisting(hit.id, hit.title)"
          >{{ hit.title }}<span v-if="hit.inn" class="text-muted-foreground"> {{ t('· ИНН') }} {{ hit.inn }}</span></Button>
          <label class="mt-2 flex items-center gap-2"><input v-model="duplicates.acknowledged.value" type="checkbox" data-test="quick-contact-duplicate-ack" /> {{ t('Это другая организация — создать новую') }}</label>
        </div>
      </template>
    </div>
    <Button type="submit" variant="default" size="sm" class="sm:mt-5" :disabled="!canSave || saving" data-test="quick-contact-save">{{ saving ? t('Сохраняем…') : creating ? t('Создать и сохранить') : t('Сохранить') }}</Button>
    <p v-if="error" class="text-xs text-destructive sm:col-span-3" role="alert">{{ error }}</p>
  </form>
</template>
