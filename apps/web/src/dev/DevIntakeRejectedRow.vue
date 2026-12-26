<script setup lang="ts">
// Строка отклонённой задачи: кто и когда отклонил, причина с пояснением, «Вернуть».
import { computed } from 'vue';
import type { IntakeItem } from '../api';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Undo2 } from '@/components/icons';
import DevTag from './DevTag.vue';
import PersonAvatar from './PersonAvatar.vue';
import { severityTone, typeMark } from './dev-tones';
import { dayOf, rejectView } from './intake-rejected';
import { extraLabels, severityLabel } from './intake-rows';
import { t } from '@/i18n';

const props = defineProps<{
  item: IntakeItem;
  taskKey: string;
  selected: boolean;
  checked: boolean;
  busy: boolean;
}>();

const emit = defineEmits<{
  (e: 'select'): void;
  (e: 'toggle', on: boolean): void;
  (e: 'open-record', id: number): void;
  (e: 'restore'): void;
}>();

const type = computed(() => typeMark(props.item.labels));
const why = computed(() => rejectView(props.item));
const meta = computed(() => {
  const item = props.item;
  const parts = [item.triagedAt ? t('Отклонено {v0}', { v0: dayOf(item.triagedAt) }) : t('Отклонено')];
  if (item.triagedByName) parts.push(item.triagedByName);
  parts.push(t('автор: {v0}', { v0: item.authorName ?? t('не указан') }));
  if (item.gitRepoPath && item.gitIssueIid != null) parts.push(`${item.gitRepoPath} #${item.gitIssueIid}`);
  return parts.join(' · ');
});
</script>

<template>
  <!-- Строка выбирается щелчком в любом месте и клавишей Enter; кнопки внутри живут сами. -->
  <!-- eslint-disable-next-line vuejs-accessibility/no-static-element-interactions -->
  <article
    :data-test="`intake-item-${item.id}`"
    :aria-current="selected ? 'true' : undefined"
    tabindex="0"
    class="flex cursor-pointer items-center gap-3 border-b border-border px-4 py-3 outline-none transition-colors last:border-b-0 focus-visible:focus-ring max-sm:flex-wrap"
    :class="selected ? 'bg-primary/5' : 'hover:bg-accent/50'"
    @click="emit('select')"
    @keydown.enter.self.prevent="emit('select')"
  >
    <Checkbox
      :model-value="checked"
      :aria-label="t('Выбрать задачу {v0}', { v0: taskKey })"
      :data-test="`intake-check-${item.id}`"
      @click.stop
      @update:model-value="emit('toggle', $event === true)"
    />
    <PersonAvatar :name="item.authorName ?? '?'" :kind="item.authorKind" class="size-8 text-xs" />

    <div class="flex min-w-0 flex-1 flex-col gap-1 max-sm:basis-40">
      <p class="text-xs text-muted-foreground sm:truncate">{{ meta }}</p>
      <Button
        type="button"
        variant="link"
        size="xs"
        class="h-auto justify-start p-0 text-left text-sm whitespace-normal text-foreground"
        :title="t('Открыть карточку задачи')"
        @click.stop="emit('open-record', item.id)"
      >
        <span class="line-clamp-2 break-words"><span class="mr-1 font-mono text-xs text-muted-foreground">{{ taskKey }}</span>{{ item.title }}</span>
      </Button>
      <div class="flex flex-wrap items-center gap-1.5">
        <DevTag v-if="type" :tone="type.tone">{{ type.label }}</DevTag>
        <DevTag v-if="item.severity" v-bind="severityTone(item.severity)">{{ severityLabel(item.severity) }}</DevTag>
        <DevTag v-if="item.area || item.module">{{ item.area ?? item.module }}</DevTag>
        <DevTag v-for="l in extraLabels(item.labels)" :key="l">{{ l }}</DevTag>
        <DevTag tone="neutral" :data-test="`intake-reason-${item.id}`">{{ t('Причина:') }} {{ why.label }}</DevTag>
        <span v-if="item.projectName" class="text-xs text-muted-foreground">{{ item.projectName }}</span>
      </div>
      <p v-if="why.note" class="line-clamp-2 break-words text-xs text-muted-foreground">{{ why.note }}</p>
    </div>

    <Button
      type="button"
      size="sm"
      variant="outline"
      class="shrink-0 max-sm:ml-[4.5rem]"
      :data-test="`intake-restore-${item.id}`"
      :disabled="busy"
      @click.stop="emit('restore')"
    >
      <Undo2 /> {{ t('Вернуть') }} </Button>
  </article>
</template>
