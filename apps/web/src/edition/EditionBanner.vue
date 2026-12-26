<script setup lang="ts">
import { computed } from 'vue';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { editionContext } from './index';
import { t, intlLocale } from '@/i18n';

const emit = defineEmits<{ 'open-license': [] }>();

const status = computed(() => editionContext.value.status);
const visible = computed(() => (
  editionContext.value.edition === 'enterprise'
  && (status.value === 'grace' || status.value === 'expired' || status.value === 'invalid')
));

const tone = computed<'warning' | 'danger'>(() => (status.value === 'grace' ? 'warning' : 'danger'));

function formatDate(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(intlLocale(), { day: '2-digit', month: '2-digit', year: 'numeric' });
}

const message = computed(() => {
  const ctx = editionContext.value;
  if (status.value === 'grace') {
    const until = formatDate(ctx.graceEndsAt);
    return until
      ? t('Срок действия лицензии AVATEAM истёк. Льготный период действует до {v0} — обновите ключ, чтобы избежать перевода модулей в режим чтения.', { v0: until })
      : t('Срок действия лицензии AVATEAM истёк. Идёт льготный период — обновите лицензионный ключ.');
  }
  if (status.value === 'expired') {
    return t('Лицензия AVATEAM истекла: коммерческие модули переведены в режим только для чтения и экспорта.');
  }
  return t('Лицензионный ключ AVATEAM не прошёл проверку. Проверьте настройки лицензии.');
});
</script>

<template>
  <Banner v-if="visible" :tone="tone" class="mb-3" data-testid="edition-license-banner">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <span>{{ message }}</span>
      <Button type="button" variant="outline" size="xs" @click="emit('open-license')"> {{ t('Редакция и лицензия') }} </Button>
    </div>
  </Banner>
</template>
