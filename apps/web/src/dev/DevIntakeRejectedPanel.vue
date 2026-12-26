<script setup lang="ts">
// Правая панель отклонённой задачи: что случилось, почему отклонена, что будет, если вернуть.
import { computed } from 'vue';
import type { IntakeGitlabAccess, IntakeItem } from '../api';
import { Button } from '@/components/ui/button';
import { ExternalLink, Undo2 } from '@/components/icons';
import DevTag from './DevTag.vue';
import { severityTone, typeMark } from './dev-tones';
import { gitlabStateText, rejectView, restoreEffect } from './intake-rejected';
import { severityLabel, shortDate } from './intake-rows';
import { resolutionLabel } from './task-resolution';
import { t, intlLocale } from '@/i18n';

const props = defineProps<{
  item: IntakeItem;
  taskKey: string;
  gitlab: IntakeGitlabAccess;
  meId: number | null;
  busy: boolean;
}>();

const emit = defineEmits<{
  (e: 'open-record', id: number): void;
  (e: 'restore'): void;
}>();

const type = computed(() => typeMark(props.item.labels));
const why = computed(() => rejectView(props.item));
const effect = computed(() => restoreEffect(props.item, props.gitlab, props.meId));
const when = computed(() => {
  const at = props.item.triagedAt;
  if (!at) return t('не записано');
  const stamp = new Date(at).toLocaleString(intlLocale(), { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  return props.item.triagedByName ? `${props.item.triagedByName} · ${stamp}` : stamp;
});
const facts = computed(() => [
  { name: t('Причина'), value: why.value.label },
  ...(why.value.note ? [{ name: t('Пояснение'), value: why.value.note }] : []),
  { name: t('Итог'), value: resolutionLabel(props.item.resolution) },
  { name: t('В GitLab'), value: gitlabStateText(props.item) },
  { name: t('Кто и когда'), value: when.value },
]);
const heading = 'text-xs font-semibold uppercase tracking-wide text-muted-foreground';
</script>

<template>
  <aside
    data-test="intake-panel"
    :aria-label="t('Отклонённая задача')"
    class="flex min-h-0 flex-col gap-4 overflow-y-auto rounded-lg border border-border bg-card p-5"
  >
    <header class="flex flex-col gap-2">
      <p class="flex flex-wrap items-center gap-x-1 text-xs text-muted-foreground">
        <span class="font-mono">{{ taskKey }}</span>
        <span aria-hidden="true">·</span>
        <span>{{ t('автор:') }} {{ item.authorName ?? t('не указан') }}</span>
        <span aria-hidden="true">·</span>
        <span>{{ t('заведена') }} {{ shortDate(item.createdAt) }}</span>
      </p>
      <Button
        type="button"
        variant="link"
        size="sm"
        class="block h-auto w-full whitespace-normal break-words [overflow-wrap:anywhere] p-0 text-left text-lg font-semibold leading-snug text-foreground"
        :title="t('Открыть карточку задачи')"
        @click="emit('open-record', item.id)"
      >
        {{ item.title }}
      </Button>
      <div class="flex flex-wrap items-center gap-1.5">
        <DevTag v-if="type" :tone="type.tone">{{ type.label }}</DevTag>
        <DevTag v-if="item.severity" v-bind="severityTone(item.severity)">{{ severityLabel(item.severity) }}</DevTag>
        <DevTag tone="neutral">{{ t('Отклонена') }}</DevTag>
      </div>
    </header>

    <section class="flex flex-col gap-2">
      <h3 :class="heading">{{ t('Что случилось') }}</h3>
      <p v-if="item.excerpt" class="line-clamp-6 whitespace-pre-line break-words text-sm text-foreground">{{ item.excerpt }}</p>
      <p v-else class="text-sm text-muted-foreground">{{ t('Описания нет.') }}</p>
    </section>

    <section class="flex flex-col gap-2" data-test="intake-panel-rejected">
      <h3 :class="heading">{{ t('Почему отклонена') }}</h3>
      <dl class="grid grid-cols-[110px_minmax(0,1fr)] gap-x-3 gap-y-2 text-sm">
        <template v-for="f in facts" :key="f.name">
          <dt class="text-muted-foreground">{{ f.name }}</dt>
          <dd class="whitespace-pre-line break-words text-foreground">{{ f.value }}</dd>
        </template>
      </dl>
    </section>

    <section class="flex flex-col gap-2">
      <h3 :class="heading">{{ t('Что будет, если вернуть') }}</h3>
      <div data-test="intake-restore-effect" class="flex flex-col gap-1 rounded-md bg-status-warning-bg p-3">
        <p class="text-sm font-medium text-status-warning-fg">{{ effect.title }}</p>
        <p class="text-xs text-foreground/80">{{ effect.details }}</p>
      </div>
    </section>

    <div class="flex flex-wrap items-center gap-2">
      <Button type="button" variant="default" size="sm" data-test="intake-panel-restore" :disabled="busy" @click="emit('restore')">
        <Undo2 /> {{ t('Вернуть в «Разбор»') }} </Button>
      <Button v-if="item.gitIssueUrl" as="a" size="sm" variant="outline" :href="item.gitIssueUrl" target="_blank" rel="noopener noreferrer">
        <ExternalLink /> {{ t('Открыть в GitLab') }} </Button>
      <Button type="button" size="sm" variant="ghost" @click="emit('open-record', item.id)">{{ t('Открыть задачу') }}</Button>
    </div>
    <p class="text-xs text-muted-foreground">{{ t('Причины отклонения считаются по каждому агенту — так видно, кого нужно настроить.') }}</p>
  </aside>
</template>
