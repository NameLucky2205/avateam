<script setup lang="ts">
import { Banner } from '@/components/ui/banner';
import { Lock } from '@/components/icons';
import { t } from '@/i18n';

defineProps<{ error: string | Error }>();
</script>

<template>
  <section
    v-if="typeof error !== 'string' && 'status' in error && error.status === 403"
    class="flex flex-col items-center gap-2 rounded-lg bg-muted px-5 py-12 text-center" role="status"
  >
    <Lock class="size-7 text-muted-foreground" />
    <h2 class="text-lg font-semibold">{{ t('Нет доступа к финансам') }}</h2>
    <p class="max-w-md text-sm text-muted-foreground"> {{ t('Раздел «Финансы» доступен только владельцу аккаунта с подключённой интеграцией 1С.') }} </p>
    <p class="text-sm">{{ t('Если вам нужны финансовые данные, обратитесь к владельцу аккаунта.') }}</p>
  </section>
  <Banner v-else tone="danger">
    {{ typeof error === 'string' ? error : error.message }}
  </Banner>
</template>
