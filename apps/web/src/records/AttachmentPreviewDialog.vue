<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { api, type RecordAttachment } from '../api';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import AttachmentPreviewPane from './AttachmentPreviewPane.vue';
import { t, intlLocale } from '@/i18n';

const props = defineProps<{ attachment: RecordAttachment | null; recordId?: number; compare?: boolean }>();
const emit = defineEmits<{ (event: 'close'): void; (event: 'download', file: RecordAttachment): void;
  (event: 'commented'): void; (event: 'revised'): void }>();
const versions = ref<RecordAttachment[]>([]);
const selected = ref([1, 1]);
const comparing = ref(false);
const error = ref('');
const loading = ref(false);
const panes = computed(() => selected.value.slice(comparing.value ? 0 : 1)
  .map(version => versions.value.find(file => (file.version ?? 1) === version)));

function label(file: RecordAttachment): string {
  const date = new Date(file.createdAt).toLocaleString(intlLocale(), { dateStyle: 'short', timeStyle: 'short' });
  return [t('Версия {v0}', { v0: file.version ?? 1 }), date, file.uploadedByName].filter(Boolean).join(' · ');
}

watch(() => [props.attachment, props.recordId] as const, async ([file, recordId], _, onCleanup) => {
  error.value = '';
  loading.value = false;
  versions.value = file ? [file] : [];
  comparing.value = false;
  if (!file) return;
  const current = file.version ?? 1;
  selected.value = [Math.max(1, current - 1), current];
  if (current < 2 || !recordId) return;
  const controller = new AbortController();
  onCleanup(() => controller.abort());
  loading.value = true;
  try {
    const history = await api.attachmentVersions(recordId, file.id, controller.signal);
    if (controller.signal.aborted) return;
    versions.value = history;
    comparing.value = !!props.compare && history.length > 1;
  } catch (e) {
    if (!controller.signal.aborted) error.value = e instanceof Error ? e.message : t('Не удалось прочитать историю версий');
  } finally {
    if (!controller.signal.aborted) loading.value = false;
  }
}, { immediate: true });

function toggleCompare(): void {
  if (!comparing.value) {
    const other = versions.value.find(file => file.version !== selected.value[1]);
    if (other?.version) selected.value[0] = other.version;
  }
  comparing.value = !comparing.value;
}
</script>

<template>
  <Dialog :open="attachment != null" @update:open="(open) => { if (!open) emit('close') }">
    <DialogContent class="flex max-h-[90dvh] w-[96vw] min-w-0 flex-col overflow-hidden" :class="comparing ? 'max-w-7xl' : 'max-w-5xl'">
      <DialogHeader><DialogTitle class="break-words pr-6">{{ attachment?.filename }}</DialogTitle></DialogHeader>
      <p v-if="loading" role="status" class="text-sm">{{ t('Загружаем историю версий…') }}</p>
      <p v-if="error" role="alert" class="text-sm text-destructive">{{ error }}</p>
      <Button v-if="versions.length > 1" size="sm" variant="outline" class="self-start" :aria-pressed="comparing" @click="toggleCompare">
        {{ comparing ? t('Одна версия') : t('Сравнить рядом') }}
      </Button>
      <div v-if="!loading" class="grid min-h-0 min-w-0 gap-4 overflow-auto" :class="comparing ? 'sm:grid-cols-2' : 'grid-cols-1'">
        <section v-for="(file, index) in panes" :key="index" class="flex min-h-0 min-w-0 flex-col gap-2">
          <template v-if="file">
            <template v-if="versions.length > 1">
              <Select
                :model-value="String(selected[comparing ? index : 1])"
                @update:model-value="selected[comparing ? index : 1] = Number($event)"
              >
                <SelectTrigger
                  class="h-9 w-full min-w-0 text-sm"
                  :aria-label="comparing ? (index ? t('Правая версия') : t('Левая версия')) : t('Версия файла')"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem
                    v-for="entry in versions"
                    :key="entry.version"
                    :value="String(entry.version)"
                    :disabled="comparing && entry.version === selected[1 - index]"
                  >{{ label(entry) }}</SelectItem>
                </SelectContent>
              </Select>
              <div class="flex min-w-0 items-center gap-2 text-xs">
                <span class="min-w-0 flex-1 truncate" :title="file.filename">{{ file.filename }}</span>
                <Button variant="link" size="sm" @click="emit('download', file)">{{ t('Скачать версию') }} {{ file.version }}</Button>
              </div>
            </template>
            <AttachmentPreviewPane :attachment="file" :record-id="recordId" :current="file.version === versions[0]?.version"
              @commented="emit('commented')" @revised="emit('revised')" />
          </template>
        </section>
      </div>
    </DialogContent>
  </Dialog>
</template>
