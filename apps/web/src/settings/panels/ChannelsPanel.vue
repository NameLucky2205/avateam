<script setup lang="ts">
/**
 * «Настройки → Каналы»: подключения и боты (GitLab #295).
 *
 * Было: блок «Подключения и боты» жил свёрнутым под журналом рабочего раздела
 * «Каналы», и администратор искал его прокруткой до самого низа. Подключение
 * бота — настройка организации, поэтому оно здесь, рядом с «Обращениями».
 */
import { onMounted, ref } from 'vue';
import { Button } from '@/components/ui/button';
import { RefreshCw } from '@/components/icons';
import ChannelBotsPanel from '../../channels/ChannelBotsPanel.vue';
import { CHANNEL_TONE_CLASS, channelStateHint, channelStateTone, type ChannelStatusSummary } from '../../channels/channel-status';
import { loadChannelStatuses } from '../../channels/channel-bots';
import { t } from '@/i18n';

const statuses = ref<ChannelStatusSummary[]>([]);
const error = ref('');
const loading = ref(false);

async function load(): Promise<void> {
  loading.value = true; error.value = '';
  try { statuses.value = await loadChannelStatuses(); }
  catch (e) { error.value = e instanceof Error ? e.message : t('Не удалось проверить подключения. Повторите попытку.'); }
  finally { loading.value = false; }
}
onMounted(() => { void load(); });
</script>

<template>
  <div class="min-w-0">
    <section class="mb-6 rounded-card border bg-card p-4 shadow-card" :aria-label="t('Состояние каналов')">
      <div class="mb-3 flex flex-wrap items-center gap-2">
        <h2 class="text-base font-semibold">{{ t('Подключения') }}</h2>
        <span class="flex-1"></span>
        <Button variant="ghost" size="sm" :disabled="loading" @click="load"><RefreshCw class="size-3.5" :class="loading ? 'animate-spin' : ''" />{{ t('Проверить') }}</Button>
      </div>
      <p v-if="error" role="alert" class="mb-3 text-sm text-destructive">{{ error }}</p>
      <ul v-if="statuses.length" class="flex flex-wrap gap-2">
        <li v-for="item in statuses" :key="item.channel" class="inline-flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-sm" :title="item.hint || channelStateHint(item)">
          <span class="size-2 shrink-0 rounded-full" :class="CHANNEL_TONE_CLASS[channelStateTone(item)]" aria-hidden="true"></span>
          <span>{{ channelStateHint(item) }}</span>
        </li>
      </ul>
      <p v-else-if="!loading && !error" class="text-sm text-muted-foreground">{{ t('Состояние каналов ещё не получено.') }}</p>
      <p v-if="statuses.some((s) => s.hint)" class="mt-3 text-xs text-muted-foreground">
        <template v-for="item in statuses.filter((s) => s.hint)" :key="item.channel">{{ item.label }}: {{ item.hint }}<br /></template>
      </p>
    </section>
    <ChannelBotsPanel />
  </div>
</template>
