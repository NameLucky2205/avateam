<script setup lang="ts">
// Страница «О программе»: текущая версия, как выходят версии, и все версии
// по порядку — что в каждой появилось и что исправлено, по разделам.
//
// Жалоба владельца 21.11.2026: «Все версии» в окне «Что нового» показывали то
// же, что уже было на экране, и никуда не вели — прошлых версий видно не было.
// Теперь окно ведёт сюда, а прошлые версии (0.0.4 и раньше) описаны записями
// changes/*.md с версией и датой.
import { computed, onMounted, ref } from 'vue';
import { api, type ChangelogHistory } from '../api';
import { AlertTriangle, Loader2, RefreshCw, GlassIcon } from '@/components/icons';
import { Button } from '@/components/ui/button';
import AppLogo from '@/components/brand/AppLogo.vue';
import WhatsNewSections from './WhatsNewSections.vue';
import { countLine, fullDayOf, pageReleases } from './whats-new-view';
import { t } from '@/i18n';

const history = ref<ChangelogHistory | null>(null);
const loading = ref(false);
const error = ref('');

async function load(): Promise<void> {
  loading.value = true;
  error.value = '';
  try {
    history.value = await api.changelog.history();
  } catch (e) {
    error.value = e instanceof Error ? e.message : t('Не удалось загрузить версии');
  } finally {
    loading.value = false;
  }
}
onMounted(() => { void load(); });

const current = computed(() => history.value?.current ?? null);
const releases = computed(() => (history.value ? pageReleases(history.value) : []));
const pending = computed(() => history.value?.pending ?? []);
</script>

<template>
  <div class="mx-auto max-w-4xl">
    <header class="mb-5 flex items-center gap-3">
      <GlassIcon name="info" :size="34" />
      <div class="min-w-0">
        <h2 class="text-lg font-semibold leading-tight text-foreground">{{ t('О программе') }}</h2>
        <p class="text-xs text-muted-foreground">{{ t('Версии Team ERP и что в них менялось') }}</p>
      </div>
      <div class="flex-1"></div>
      <Button
        type="button"
        variant="outline"
        size="sm"
        :disabled="loading"
        @click="load"
      >
        <RefreshCw class="size-4" :class="{ 'animate-spin': loading }" /> {{ t('Обновить') }} </Button>
    </header>

    <section class="mb-6 flex items-start gap-4 rounded-lg border bg-card px-4 py-4">
      <AppLogo :size="40" />
      <div class="min-w-0 space-y-1">
        <p class="text-base font-semibold text-foreground">
          Team ERP{{ current ? ` ${t('· версия {v0}', { v0: current.version })}` : '' }}
        </p>
        <p v-if="current" class="text-sm text-muted-foreground">{{ t('Выпущена') }} {{ fullDayOf(current.releasedAt) }}</p>
        <p class="text-sm text-muted-foreground"> {{ t('Новая версия выходит, когда накопилось 5 новинок или 15 исправлений. Выкладки между ними — обновления текущей версии: они видны ниже, в блоке «Обновления после версии».') }} </p>
      </div>
    </section>

    <div
      v-if="error"
      class="mb-4 flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2.5 text-sm text-destructive"
    >
      <AlertTriangle class="mt-0.5 size-4 shrink-0" />
      <span>{{ error }}{{ t('. Нажмите «Обновить», чтобы повторить.') }}</span>
    </div>

    <div v-if="loading && !history" class="flex items-center gap-2 text-sm text-muted-foreground">
      <Loader2 class="size-4 animate-spin" /> {{ t('Загружаем версии…') }} </div>

    <div v-else-if="history" class="space-y-6">
      <section v-if="pending.length" class="rounded-lg border px-4 py-4">
        <h3 class="text-sm font-semibold text-foreground">{{ t('Обновления после версии') }} {{ current?.version }}</h3>
        <p class="mb-3 text-xs text-muted-foreground">{{ countLine(pending) }} {{ t('· войдут в следующую версию') }}</p>
        <WhatsNewSections :entries="pending" />
      </section>

      <section v-for="r in releases" :key="r.version" class="rounded-lg border px-4 py-4">
        <h3 class="flex flex-wrap items-baseline gap-x-2 text-sm font-semibold text-foreground"> {{ t('Версия') }} {{ r.version }}
          <span v-if="r.current" class="rounded bg-primary/10 px-1.5 py-px text-[11px] font-medium text-primary">{{ t('текущая') }}</span>
        </h3>
        <p class="mb-3 text-xs text-muted-foreground">{{ fullDayOf(r.releasedAt) }} · {{ countLine(r.entries) }}</p>
        <WhatsNewSections :entries="r.entries" />
      </section>

      <p v-if="!releases.length && !pending.length" class="text-sm text-muted-foreground"> {{ t('Описаний версий пока нет.') }} </p>
    </div>
  </div>
</template>
