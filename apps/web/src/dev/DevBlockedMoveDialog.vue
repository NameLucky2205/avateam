<script setup lang="ts">
// Один вопрос перед переносом, до оптимистичного обновления и возможного повтора с согласием на каскад.
import { onBeforeUnmount, shallowRef } from 'vue';
import { api } from '../api';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { loadEarlyCloseWarning } from './release-basis';
import { blockersFromLinks, formatBlockedBadgeLabel, openBlockerDropMessage, type BlockerFilterableCard } from './board-cards';
import { t } from '@/i18n';

/** Плитка доски: блокеры и «код ещё не на проде» на ней уже посчитаны. */
type TileSource = BlockerFilterableCard & { id?: number; git?: { unreleased?: true } };

const pending = shallowRef<{
  title: string;
  /** Блокер; null — спрашиваем только про код. */
  message: string | null;
  /** Код задачи ещё не на последнем этапе схемы выкладки (GitLab #384). */
  early: string | null;
  details: string[];
  action: string;
  resolve: (accepted: boolean) => void;
} | null>(null);
let checking = false;
let disposed = false;

function finish(accepted: boolean): void {
  const request = pending.value;
  pending.value = null;
  request?.resolve(accepted);
}

onBeforeUnmount(() => {
  disposed = true;
  finish(false);
});

async function ask(source: TileSource | number, column?: string): Promise<boolean> {
  if (checking || pending.value) return false;
  checking = true;
  try {
    // У плитки уже есть открытые блокеры. Для отдельной карточки и подзадачи читаем их перед действием.
    const card = typeof source === 'number' ? blockersFromLinks(await api.recordLinks(source)) : source;
    if (disposed) return false;
    const id = typeof source === 'number' ? source : source.git?.unreleased ? source.id : undefined;
    const early = id == null ? null : await loadEarlyCloseWarning(id, api.recordGit);
    if (disposed) return false;
    const blocked = !!card.blockedByCount;
    if (!blocked && !early) return true;
    return new Promise<boolean>((resolve) => {
      pending.value = {
        title: blocked ? t('Задача заблокирована') : t('Код ещё не выложен до конца'),
        early,
        message: !blocked ? null : column === undefined
          ? t('Задача заблокирована: {v0}. Всё равно завершить?', { v0: formatBlockedBadgeLabel(card) })
          : openBlockerDropMessage(card, column),
        action: column === undefined ? t('Завершить') : t('Перенести'),
        details: card.blockedBy?.length
          ? card.blockedBy.map((b) => `${b.key} — ${b.title}`)
          : (card.blockedByTitles ?? []),
        resolve,
      };
    });
  } finally {
    checking = false;
  }
}

defineExpose({ ask });
</script>

<template>
  <Dialog :open="pending !== null" @update:open="(v) => { if (!v) finish(false); }">
    <DialogContent class="sm:max-w-md">
      <DialogHeader><DialogTitle>{{ pending?.title }}</DialogTitle></DialogHeader>
      <div class="space-y-2 text-sm" data-test="blocked-drop-dialog">
        <p v-if="pending?.message" class="text-foreground">{{ pending.message }}</p>
        <ul v-if="pending?.details.length" class="list-disc space-y-0.5 pl-5 text-xs text-muted-foreground">
          <li v-for="(item, index) in pending.details" :key="index">{{ item }}</li>
        </ul>
        <p v-if="pending?.early" class="text-foreground" data-test="early-close-warning">
          {{ pending.early }}{{ pending.message ? '' : t(' Закрыть можно и сейчас — в ленте останется отметка.') }}
        </p>
      </div>
      <DialogFooter>
        <Button variant="ghost" data-test="blocked-drop-cancel" @click="finish(false)">{{ t('Отмена') }}</Button>
        <Button data-test="blocked-drop-confirm" @click="finish(true)">{{ pending?.action }}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
