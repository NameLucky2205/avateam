<script setup lang="ts">
// Двухстрочная строка «Входящих»: кто завёл и откуда, заголовок, тип / серьёзность /
// компонент / метки, справа — подсказка дубля и действия.
import { computed } from 'vue';
import type { IntakeItem } from '../api';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Check, Clock, ExternalLink, GitMerge } from '@/components/icons';
import DevTag from './DevTag.vue';
import PersonAvatar from './PersonAvatar.vue';
import { severityTone, typeMark } from './dev-tones';
import { SAME_TASK_PCT, extraLabels, relativeAge, severityLabel, shortDate } from './intake-rows';
import { t } from '@/i18n';

const props = defineProps<{
  item: IntakeItem;
  /** Ключ самой задачи: «AVA-62138» или «KZ-62138». */
  taskKey: string;
  selected: boolean;
  checked: boolean;
  /** Первая похожая задача тоже во «Входящих» (иначе она уже в работе). */
  hintInInbox: boolean;
  /** Ключ первой похожей задачи: «ERP-377»; null — подсказки нет. */
  hintKey: string | null;
  busy: boolean;
  accepting: boolean;
}>();

const emit = defineEmits<{
  (e: 'select'): void;
  (e: 'toggle', on: boolean): void;
  (e: 'open-record', id: number): void;
  (e: 'accept', event: MouseEvent): void;
  (e: 'snooze'): void;
  (e: 'reject'): void;
  (e: 'quick-merge'): void;
}>();

const type = computed(() => typeMark(props.item.labels));
const hint = computed(() => props.item.duplicateHints[0] ?? null);
/** Заголовки почти совпадают: только тогда главное действие — склеить или открыть, а не принять. */
const nearlySame = computed(() => hint.value != null && hint.value.similarityPct >= SAME_TASK_PCT);
const meta = computed(() => {
  const item = props.item;
  const parts = [item.authorName ?? t('Автор не указан')];
  if (item.gitRepoPath && item.gitIssueIid != null) parts.push(`${item.gitRepoPath} #${item.gitIssueIid}`);
  parts.push(relativeAge(item.createdAt));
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
    class="flex cursor-pointer items-center gap-3 border-b max-sm:flex-wrap border-border px-4 py-3 transition-colors outline-none last:border-b-0 focus-visible:focus-ring"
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
    <PersonAvatar
      :name="item.authorName ?? '?'"
      :kind="item.authorKind"
      class="size-8 text-xs"
      :title="item.authorKind === 'agent' ? t('Задачу завёл агент') : item.authorKind === 'integration' ? t('Задача из GitLab, автор в ERP не найден') : undefined"
    />

    <div class="flex min-w-0 flex-1 flex-col gap-1 max-sm:basis-40">
      <p class="truncate text-xs text-muted-foreground">{{ meta }}</p>
      <Button
        type="button"
        variant="link"
        size="xs"
        class="h-auto min-w-0 justify-start p-0 text-left text-sm whitespace-normal text-foreground"
        :title="t('Открыть карточку задачи')"
        @click.stop="emit('open-record', item.id)"
      >
        <span class="line-clamp-2 break-words [overflow-wrap:anywhere]"><span class="mr-1 font-mono text-xs text-muted-foreground">{{ taskKey }}</span>{{ item.title }}</span>
      </Button>
      <div class="flex flex-wrap items-center gap-1.5">
        <DevTag v-if="type" :tone="type.tone">{{ type.label }}</DevTag>
        <DevTag v-if="item.severity" v-bind="severityTone(item.severity)">{{ severityLabel(item.severity) }}</DevTag>
        <DevTag v-if="item.area || item.module">{{ item.area ?? item.module }}</DevTag>
        <DevTag v-for="l in extraLabels(item.labels)" :key="l">{{ l }}</DevTag>
        <span v-if="item.projectName" class="text-xs text-muted-foreground">{{ item.projectName }}</span>
        <span v-if="item.snoozedUntil" class="inline-flex items-center gap-1 text-xs text-status-warning-fg">
          <Clock class="size-3" /> {{ t('До') }} {{ shortDate(item.snoozedUntil) }}
        </span>
        <DevTag v-if="item.waitAuthorReply" tone="warning">{{ t('До ответа автора') }}</DevTag>
        <DevTag
          v-if="(item.waitingTicketCount ?? 0) > 0"
          tone="warning"
          :title="t('Открытых обращений клиентов: {v0}', { v0: item.waitingTicketCount })"
          :data-test="`intake-waiting-tickets-${item.id}`"
        >{{ t('Ждут клиенты:') }} {{ item.waitingTicketCount }}</DevTag>
      </div>
    </div>

    <!-- На узком экране действия уходят под текст строки, а не сжимают его. -->
    <div class="flex flex-wrap items-center gap-1.5 max-sm:w-full sm:shrink-0 sm:justify-end">
      <!-- У выбранной строки дубли показывает панель справа -->
      <template v-if="hint && !selected">
        <DevTag v-if="hintInInbox || !nearlySame" tone="warning">{{ t('Похоже на') }} {{ hintKey }} · {{ hint.similarityPct }}%</DevTag>
        <DevTag v-else tone="info">{{ t('Уже в ERP:') }} {{ hintKey }} · {{ hint.similarityPct }}%</DevTag>
      </template>

      <template v-if="selected">
        <Button
          type="button"
          size="sm"
          variant="outline"
          :data-test="`intake-accept-${item.id}`"
          :disabled="busy || accepting"
          @click.stop="emit('accept', $event)"
        >
          <Check /> {{ t('Принять') }} </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          :data-test="`intake-row-snooze-${item.id}`"
          :disabled="busy"
          @click.stop="emit('snooze')"
        > {{ t('Отложить') }} </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          :data-test="`intake-row-reject-${item.id}`"
          :disabled="busy"
          @click.stop="emit('reject')"
        > {{ t('Отклонить') }} </Button>
      </template>
      <Button
        v-else-if="nearlySame && hintInInbox"
        type="button"
        size="sm"
        variant="outline"
        :data-test="`intake-row-merge-${item.id}`"
        :disabled="busy"
        @click.stop="emit('quick-merge')"
      >
        <GitMerge /> {{ t('Склеить') }} </Button>
      <Button
        v-else-if="hint && nearlySame"
        type="button"
        size="sm"
        variant="outline"
        :data-test="`intake-row-open-${item.id}`"
        @click.stop="emit('open-record', hint.id)"
      >
        <ExternalLink /> {{ t('Открыть в ERP') }} </Button>
      <Button
        v-else
        type="button"
        size="sm"
        variant="outline"
        :data-test="`intake-accept-${item.id}`"
        :disabled="busy || accepting"
        @click.stop="emit('accept', $event)"
      >
        <Check /> {{ t('Принять') }} </Button>
    </div>
  </article>
</template>
