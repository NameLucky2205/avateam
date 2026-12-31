<script setup lang="ts">
// Строка «Бэклога» (GitLab #380): кто завёл и сколько лежит, название, тип /
// серьёзность / компонент; справа — готовность, оценка и одно главное действие.
import { computed } from 'vue';
import { CARRY_WARN_FROM } from '@avateam/shared';
import type { BacklogItem } from '../api';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { GripVertical } from '@/components/icons';
import DevTag from './DevTag.vue';
import PersonAvatar from './PersonAvatar.vue';
import { severityTone, typeMark, type DevTone } from './dev-tones';
import { severityLabel } from './intake-rows';
import { lyingFor, readinessBadge } from './backlog-rows';
import { missedHint, missedText } from './sprint-close-plan';
import { t } from '@/i18n';

const props = defineProps<{
  item: BacklogItem;
  taskKey: string;
  selected: boolean;
  checked: boolean;
  busy: boolean;
  /** Подпись оценки по шкале доски: «3 оч.», «M». */
  estimate: string;
  /** Спринт, в котором стоит строка; null — очередь. */
  sprintName: string | null;
  /** Подпись главной кнопки; null — кнопки нет. */
  action: string | null;
  /** Почему кнопка недоступна. */
  actionHint?: string;
  /** Куда встанет перетаскиваемая задача относительно этой строки. */
  drop: 'before' | 'after' | null;
  /** Включён режим быстрой оценки: активная строка выделена чётче. */
  quickMode?: boolean;
}>();

const emit = defineEmits<{
  (e: 'select'): void;
  (e: 'toggle', on: boolean): void;
  (e: 'open-record'): void;
  (e: 'act'): void;
  (e: 'drag-start', event: DragEvent): void;
  (e: 'drag-end'): void;
}>();

const type = computed(() => typeMark(props.item.labels));
const meta = computed(() => [
  props.taskKey,
  props.sprintName ? t('в «{v0}»', { v0: props.sprintName }) : lyingFor(props.item.since),
  ...(props.item.authorName ? [t('автор {v0}', { v0: props.item.authorName })] : []),
].join(' · '));
const missed = computed(() => props.item.carries ?? 0);
const transfers = computed(() => props.item.releaseTransferCount ?? 0);
const waitingTickets = computed(() => props.item.waitingTicketCount ?? 0);
const ready = computed(() => readinessBadge(props.item));
const READY_TONE: Record<ReturnType<typeof readinessBadge>['tone'], DevTone> = { ok: 'success', warn: 'warning', muted: 'neutral' };
const movable = computed(() => props.item.canChange && props.item.boardId != null);
const handleHint = computed(() => (movable.value
  ? t('Перетащите, чтобы поменять порядок, веху или взять в спринт')
  : props.item.canChange ? t('Задача не стоит на доске — порядка у неё нет') : t('Нет права менять эту задачу')));
</script>

<template>
  <!-- Строка выбирается щелчком в любом месте и клавишей Enter; кнопки внутри живут сами. -->
  <!-- eslint-disable-next-line vuejs-accessibility/no-static-element-interactions -->
  <article
    :data-test="`backlog-item-${item.id}`"
    :aria-current="selected ? 'true' : undefined"
    tabindex="0"
    class="relative flex cursor-pointer items-center gap-3 border-b border-border px-3 py-3 outline-none transition-colors last:border-b-0 focus-visible:focus-ring max-sm:flex-wrap sm:px-4"
    :class="selected ? (quickMode ? 'bg-primary/10 ring-1 ring-inset ring-primary/40' : 'bg-primary/5') : 'hover:bg-accent/50'"
    @click="emit('select')"
    @keydown.enter.self.prevent="emit('select')"
  >
    <span
      v-if="drop"
      aria-hidden="true"
      class="pointer-events-none absolute inset-x-0 h-0.5 bg-primary"
      :class="drop === 'before' ? 'top-0' : 'bottom-0'"
    />
    <!-- Ручка — только мышью; с клавиатуры и телефона порядок меняют в меню «Ещё» панели. -->
    <span
      class="-mr-1 shrink-0 text-muted-foreground max-sm:hidden"
      :class="movable && !busy ? 'cursor-grab active:cursor-grabbing' : 'opacity-40'"
      :draggable="movable && !busy"
      :title="handleHint"
      :data-test="`backlog-handle-${item.id}`"
      aria-hidden="true"
      @dragstart.stop="emit('drag-start', $event)"
      @dragend="emit('drag-end')"
    >
      <GripVertical class="size-4" />
    </span>
    <Checkbox
      v-if="!sprintName"
      :model-value="checked"
      :disabled="!item.canChange"
      :aria-label="t('Выбрать задачу {v0}', { v0: taskKey })"
      :data-test="`backlog-check-${item.id}`"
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
        class="h-auto min-h-6 justify-start px-0 py-0.5 text-left text-sm whitespace-normal text-foreground"
        :title="t('Открыть карточку задачи')"
        @click.stop="emit('open-record')"
      >
        <span class="line-clamp-2 break-words">{{ item.title }}</span>
      </Button>
      <div v-if="type || item.severity || item.component" class="flex flex-wrap items-center gap-1.5">
        <DevTag v-if="type" :tone="type.tone">{{ type.label }}</DevTag>
        <DevTag v-if="item.severity" v-bind="severityTone(item.severity)">{{ severityLabel(item.severity) }}</DevTag>
        <DevTag v-if="item.component" :title="item.component">{{ item.component }}</DevTag>
      </div>
    </div>

    <div class="flex flex-wrap items-center gap-1.5 max-sm:w-full sm:shrink-0 sm:justify-end">
      <DevTag
        v-if="waitingTickets > 0"
        tone="warning"
        :title="t('Ждут открытых обращений клиентов: {v0}', { v0: waitingTickets })"
        :data-test="`backlog-waiting-tickets-${item.id}`"
      >{{ t('Ждут клиенты:') }} {{ waitingTickets }}</DevTag>
      <DevTag
        v-if="transfers >= 2"
        tone="warning"
        :title="t('Задача переносилась между релизами {v0} раз(а)', { v0: transfers })"
        :data-test="`backlog-transfers-${item.id}`"
      >{{ t('Перенесено') }} {{ transfers }}×</DevTag>
      <DevTag v-if="missed >= CARRY_WARN_FROM" tone="warning" :title="missedHint(missed)" :data-test="`backlog-missed-${item.id}`">{{ missedText(missed) }}</DevTag>
      <DevTag :tone="READY_TONE[ready.tone]">{{ ready.label }}</DevTag>
      <DevTag :data-test="`backlog-est-${item.id}`">{{ estimate }}</DevTag>
      <Button
        v-if="action"
        type="button"
        size="sm"
        variant="outline"
        class="max-w-44 disabled:pointer-events-auto max-sm:ml-auto"
        :data-test="`backlog-act-${item.id}`"
        :disabled="busy || !item.canChange || Boolean(actionHint)"
        :title="actionHint ?? t(action)"
        @click.stop="emit('act')"
      >
        <span class="truncate">{{ t(action) }}</span>
      </Button>
    </div>
  </article>
</template>
