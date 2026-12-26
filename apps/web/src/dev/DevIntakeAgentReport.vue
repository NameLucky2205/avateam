<script setup lang="ts">
// «Отчёт по агенту»: сколько его задач принято и из-за чего отклоняли остальные.
import { computed } from 'vue';
import type { IntakeAgentStat } from '../api';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { reasonShares } from './intake-rejected';
import { acceptedPct } from './intake-rows';
import { t } from '@/i18n';

const props = defineProps<{ open: boolean; name: string; stat: IntakeAgentStat | undefined }>();
const emit = defineEmits<{ (e: 'close'): void }>();

const shares = computed(() => reasonShares(props.stat));
const tiles = computed(() => {
  const s = props.stat;
  return [
    { label: t('Разобрано'), value: String(s?.triaged ?? 0) },
    { label: t('Принято'), value: s ? `${s.accepted} · ${acceptedPct(s) ?? 0} %` : '0' },
    { label: t('Отклонено'), value: String(s?.rejected ?? 0) },
    { label: t('Склеено как дубль'), value: String(s ? Math.max(0, s.triaged - s.accepted - s.rejected) : 0) },
  ];
});
</script>

<template>
  <Dialog :open="open" @update:open="(v) => { if (!v) emit('close'); }">
    <DialogContent class="sm:max-w-[520px]">
      <DialogHeader>
        <DialogTitle>{{ name }}{{ t(': разбор задач') }}</DialogTitle>
        <DialogDescription>{{ t('За всё время, по всем проектам, которые вам видны.') }}</DialogDescription>
      </DialogHeader>
      <div data-test="intake-agent-report" class="flex flex-col gap-5 text-sm">
        <dl class="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
          <div v-for="t in tiles" :key="t.label" class="flex flex-col-reverse justify-end">
            <dt class="text-xs text-muted-foreground">{{ t.label }}</dt>
            <dd class="text-lg font-semibold tabular-nums text-foreground">{{ t.value }}</dd>
          </div>
        </dl>
        <section class="flex flex-col gap-3">
          <h3 class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{{ t('Почему отклоняли') }}</h3>
          <ul class="flex flex-col gap-3">
            <li v-for="r in shares" :key="r.key" class="flex flex-col gap-1">
              <span class="flex items-baseline justify-between gap-3">
                <span class="text-foreground">{{ r.label }}</span>
                <span class="shrink-0 tabular-nums text-muted-foreground">{{ r.count }} · {{ r.pct }} %</span>
              </span>
              <span class="h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden="true">
                <span class="block h-full rounded-full bg-primary" :style="{ width: `${r.pct}%` }" />
              </span>
            </li>
          </ul>
          <p v-if="shares.length === 0" class="text-muted-foreground">{{ t('Отклонений пока нет.') }}</p>
        </section>
      </div>
    </DialogContent>
  </Dialog>
</template>
