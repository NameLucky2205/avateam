<script setup lang="ts">
import { ref, useId } from 'vue';
import { req } from '../http';
import { api } from '../api';
import { confirmAction } from '@/lib/action-help';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { t } from '@/i18n';
interface Group { reasons: string[]; records: Array<{ id: number; title: string; objectTypeKey: string }>; }
const emit = defineEmits<{ 'open-record': [id: number]; changed: [] }>();
const open = ref(false); const loading = ref(false); const busy = ref(false); const error = ref('');
const groups = ref<Group[]>([]); const checked = ref(0); const truncated = ref(false);
const primary = ref<Record<number, number>>({});
const radioId = useId();

async function load() {
  if (loading.value) return;
  open.value = true; loading.value = true; error.value = '';
  primary.value = {}; groups.value = []; truncated.value = false; checked.value = 0;
  try {
    const result = await req<{ groups: Group[]; checked: number; truncated: boolean }>('/api/crm/duplicates');
    groups.value = result.groups; checked.value = result.checked; truncated.value = result.truncated;
  } catch (e) { error.value = e instanceof Error ? e.message : t('Не удалось проверить дубли'); }
  finally { loading.value = false; }
}

async function merge(source: number, target?: number) {
  if (!target || source === target || busy.value || loading.value) return;
  busy.value = true; error.value = '';
  try {
    const confirmed = await confirmAction(t('Объединить записи?'), {
      effect: t('Лента, файлы и связи #{v0} перейдут в #{v1}.', { v0: source, v1: target }),
      scope: t('Источник #{v0} попадёт в корзину либо будет помечен на удаление.', { v0: source }),
      undo: t('Автоматического отката объединения нет. Перед подтверждением проверьте обе карточки.'),
    }, { destructive: true, confirmLabel: t('Объединить') });
    if (!confirmed || !open.value) return;
    await api.mergeRecord(source, target);
    emit('changed');
    if (open.value) await load();
  } catch (e) { error.value = e instanceof Error ? e.message : t('Не удалось объединить записи'); }
  finally { busy.value = false; }
}
</script>
<template>
  <Button type="button" variant="outline" size="sm" :disabled="loading || busy" @click="load">{{ t('Возможные дубли') }}</Button>
  <Dialog v-model:open="open"><DialogContent class="max-h-[85vh] overflow-y-auto sm:max-w-3xl">
    <DialogHeader><DialogTitle>{{ t('Возможные дубли') }}</DialogTitle><DialogDescription>{{ t('Сначала выберите основную карточку в группе. Затем подтвердите перенос из другой карточки.') }}</DialogDescription></DialogHeader>
    <p v-if="loading" role="status">{{ t('Проверяем ИНН, название, телефон, email и домен…') }}</p>
    <p v-if="error" role="alert" class="text-sm text-destructive">{{ error }}</p>
    <p v-if="truncated" class="text-sm text-status-warning-fg">{{ t('Проверены первые') }} {{ checked }} {{ t('доступных карточек. Результат неполный.') }}</p>
    <p v-if="!loading && !error && !groups.length" class="text-sm text-muted-foreground">{{ t('Совпадений среди') }} {{ checked }} {{ t('доступных карточек не найдено.') }}</p>
    <fieldset v-for="(group, index) in groups" :key="index" class="min-w-0 rounded-lg border border-border p-3" :disabled="busy">
      <legend class="px-1 text-xs text-muted-foreground">{{ group.reasons.join(' · ') }}</legend>
      <div v-for="record in group.records" :key="record.id" class="flex flex-wrap items-center gap-2 py-1">
        <label class="inline-flex items-center gap-1 text-sm">
          <input v-model="primary[index]" type="radio" :name="`${radioId}-${index}`" :value="record.id" class="size-4 accent-primary" /> {{ t('Основная') }}<span class="sr-only"> {{ t('карточка №') }}{{ record.id }} {{ record.title }}</span>
        </label>
        <Button
          type="button"
          variant="link"
          size="xs"
          class="h-auto min-w-0 flex-[1_1_9rem] justify-start whitespace-normal border-0 p-0 text-left text-sm font-normal underline [overflow-wrap:anywhere]"
          @click="open = false; emit('open-record', record.id)"
        >#{{ record.id }} {{ record.title }}</Button>
        <Button v-if="primary[index] && record.id !== primary[index]" type="button" variant="destructive-soft" size="sm" class="w-full sm:w-auto" :disabled="busy" @click="merge(record.id, primary[index])">{{ t('Объединить в #') }}{{ primary[index] }}</Button>
      </div>
    </fieldset>
  </DialogContent></Dialog>
</template>
