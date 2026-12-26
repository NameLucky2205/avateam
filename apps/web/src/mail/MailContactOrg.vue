<script setup lang="ts">
// Организация контакта прямо в письме: какая указана и «прикрепить к другой».
//
// Владелец 09.12.2026: «хочу прикрепить контакт к контрагенту ЦГБ №2, а кнопки
// нет»; связь «Работает у» жила только во вкладке «Связи» карточки контакта,
// а в письме не было видно, к кому контакт уже прикреплён. По кнопке — поиск
// контрагента, в который сразу подставлено название из подписи письма
// (signature-org.ts): «Зав. отделом ГБУ РФ ЦГБ №2» → ищем «ЦГБ №2».
import { computed, ref, watch } from 'vue';
import { api, type RecordListItem } from '../api';
import { toast } from '@/components/ui/sonner';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Input } from '@/components/ui/input';
import { Building2, ChevronDown, Loader2 } from '@/components/icons';
import { orgQueriesFromSignature } from './signature-org';
import { t } from '@/i18n';

const props = defineProps<{
  contactId: number;
  contactName: string;
  org: { id: number; name: string } | null;
  bodyText: string;
}>();
const emit = defineEmits<{
  (e: 'changed', org: { id: number; name: string } | null): void;
  (e: 'openOrg', id: number): void;
}>();

const open = ref(false);
const query = ref('');
const hits = ref<RecordListItem[]>([]);
const searching = ref(false);
const saving = ref(false);
const error = ref('');
/** Название из подписи, которым искали сами, — подсказка «Из подписи: …». */
const fromSignature = ref('');
const candidates = computed(() => orgQueriesFromSignature(props.bodyText));
let seq = 0;
let timer: ReturnType<typeof setTimeout> | null = null;

const DEBOUNCE_MS = 300;
const LIMIT = 8;

async function search(term: string): Promise<RecordListItem[]> {
  const result = await api.searchRecords({
    objectTypeKey: 'counterparty', limit: LIMIT, withTotal: false,
    filter: { logic: 'OR', items: ['title', 'data.inn', 'data.legal_name'].map((field) => ({ field, op: 'contains', value: term })) },
  });
  return result.data;
}

/** При открытии: пробуем названия из подписи по очереди, пока что-то не найдётся. */
async function searchFromSignature(): Promise<void> {
  const mine = ++seq;
  hits.value = [];
  error.value = '';
  fromSignature.value = '';
  const list = candidates.value;
  query.value = list[0] ?? '';
  if (!list.length) return;
  searching.value = true;
  try {
    for (const term of list) {
      const found = await search(term);
      if (mine !== seq) return;
      if (found.length) {
        hits.value = found;
        query.value = term;
        fromSignature.value = term;
        return;
      }
    }
  } catch (e) {
    if (mine === seq) error.value = e instanceof Error ? e.message : t('Поиск не удался — попробуйте ещё раз');
  } finally {
    if (mine === seq) searching.value = false;
  }
}

watch(open, (value) => { if (value) void searchFromSignature(); });

function onInput(value: string | number | null | undefined): void {
  query.value = String(value ?? '');
  fromSignature.value = '';
  const mine = ++seq;
  if (timer) clearTimeout(timer);
  const term = query.value.trim();
  if (term.length < 2) { hits.value = []; searching.value = false; return; }
  searching.value = true;
  timer = setTimeout(async () => {
    try {
      const found = await search(term);
      if (mine === seq) { hits.value = found; error.value = ''; }
    } catch (e) {
      if (mine === seq) error.value = e instanceof Error ? e.message : t('Поиск не удался — попробуйте ещё раз');
    } finally {
      if (mine === seq) searching.value = false;
    }
  }, DEBOUNCE_MS);
}

async function attach(org: { id: number; name: string } | null): Promise<void> {
  if (saving.value) return;
  saving.value = true;
  try {
    await api.updateRecord(props.contactId, { counterpartyId: org?.id ?? null });
    toast.success(org ? t('{v0} — теперь в «{v1}»', { v0: props.contactName, v1: org.name }) : t('{v0}: организация снята', { v0: props.contactName }));
    emit('changed', org);
    open.value = false;
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось прикрепить контакт'));
  } finally {
    saving.value = false;
  }
}

const innOf = (hit: RecordListItem): string => {
  const inn = hit.data?.inn;
  return typeof inn === 'string' && inn ? t('ИНН {v0}', { v0: inn }) : '';
};
</script>

<template>
  <span class="inline-flex max-w-full items-center gap-1 text-xs">
    <Button
      v-if="org"
      type="button"
      variant="secondary"
      size="xs"
      class="h-auto min-w-0 gap-1 rounded-md px-2 py-1 text-xs [&_svg:not(.v5b-glass-icon)]:size-3.5"
      :title="t('Открыть организацию «{v0}»', { v0: org.name })"
      @click="emit('openOrg', org.id)"
    >
      <Building2 class="size-3.5 shrink-0 text-muted-foreground" />
      <span class="truncate">{{ org.name }}</span>
    </Button>
    <Popover v-model:open="open">
      <PopoverTrigger as-child>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          class="h-auto shrink-0 gap-1 rounded-md px-2 py-1 text-xs font-normal text-muted-foreground hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5"
          :aria-label="org ? t('Прикрепить контакт к другой организации') : t('Прикрепить контакт к организации')"
        >
          <Building2 v-if="!org" class="size-3.5" />
          {{ org ? t('сменить') : t('Прикрепить к организации') }}
          <ChevronDown class="!size-3" />
        </Button>
      </PopoverTrigger>
      <PopoverContent class="w-96 max-w-[calc(100vw-2rem)]" align="start" :aria-label="t('Организация контакта {v0}', { v0: contactName })">
        <p class="text-sm font-medium">{{ t('Организация контакта') }}</p>
        <p class="mb-2 text-xs text-muted-foreground">{{ contactName }}<template v-if="org"> {{ t('· сейчас:') }} {{ org.name }}</template></p>
        <Input
          :model-value="query"
          class="h-8 text-sm"
          :placeholder="t('Название или ИНН организации')"
          :aria-label="t('Найти организацию')"
          @update:model-value="onInput"
        />
        <p v-if="fromSignature" class="mt-1 text-xs text-muted-foreground">{{ t('Найдено по подписи письма: «') }}{{ fromSignature }}»</p>
        <div class="mt-2 max-h-64 overflow-y-auto">
          <div v-if="searching" class="flex items-center gap-2 px-2 py-1.5 text-xs text-muted-foreground">
            <Loader2 class="size-3.5 animate-spin" /> {{ t('Ищем…') }} </div>
          <p v-else-if="error" class="px-2 py-1.5 text-xs text-destructive">{{ error }}</p>
          <template v-else>
            <Button
              v-for="hit in hits"
              :key="hit.id"
              type="button"
              variant="ghost"
              class="h-auto min-w-0 w-full flex-col items-start gap-0 rounded px-2 py-1.5 text-left text-sm font-normal whitespace-normal focus-visible:focus-ring-inset"
              :disabled="saving || hit.id === org?.id"
              @click="attach({ id: hit.id, name: hit.title })"
            >
              <span class="w-full truncate">{{ hit.title }}<span v-if="hit.id === org?.id" class="text-xs text-muted-foreground"> {{ t('· сейчас') }}</span></span>
              <span v-if="innOf(hit)" class="text-xs text-muted-foreground">{{ innOf(hit) }}</span>
            </Button>
            <p v-if="!hits.length && query.trim().length >= 2" class="px-2 py-1.5 text-xs text-muted-foreground"> {{ t('Ничего не нашлось — уточните название или введите ИНН.') }} </p>
            <p v-else-if="!hits.length" class="px-2 py-1.5 text-xs text-muted-foreground"> {{ t('Введите название или ИНН — в подписи письма организации не нашлось.') }} </p>
          </template>
        </div>
        <Button
          v-if="org"
          type="button"
          variant="link"
          size="xs"
          class="mt-2 h-auto max-w-full whitespace-normal px-0 py-0 text-left text-xs font-normal text-muted-foreground hover:text-destructive"
          :disabled="saving"
          @click="attach(null)"
        >{{ t('Открепить от «') }}{{ org.name }}»</Button>
      </PopoverContent>
    </Popover>
  </span>
</template>
