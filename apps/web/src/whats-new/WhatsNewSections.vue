<script setup lang="ts">
// Записи «Что нового» по разделам: в каждом сначала новое, потом исправленное.
import { computed } from 'vue';
import type { WhatsNewEntry } from '../api';
import { groupBySection } from './whats-new-view';
import { t } from '@/i18n';

const props = defineProps<{ entries: WhatsNewEntry[] }>();
const groups = computed(() => groupBySection(props.entries));
</script>

<template>
  <div class="space-y-4">
    <section v-for="g in groups" :key="g.section">
      <h3 class="text-sm font-semibold text-foreground">{{ t(g.section) }}</h3>
      <ul class="mt-1.5 space-y-1.5">
        <li v-for="e in g.added" :key="e.slug" class="flex items-start gap-2 text-sm leading-snug">
          <span class="mt-0.5 shrink-0 rounded px-1.5 py-px text-[11px] font-medium bg-status-success-bg text-status-success-fg">{{ t('Новое') }}</span>
          <span class="min-w-0 text-foreground">{{ e.text }}</span>
        </li>
        <li v-for="e in g.fixed" :key="e.slug" class="flex items-start gap-2 text-sm leading-snug">
          <span class="mt-0.5 shrink-0 rounded px-1.5 py-px text-[11px] font-medium bg-status-info-bg text-status-info-fg">{{ t('Исправлено') }}</span>
          <span class="min-w-0 text-foreground">{{ e.text }}</span>
        </li>
      </ul>
    </section>
  </div>
</template>
