<script setup lang="ts">
import { computed } from 'vue';
import { Button } from '@/components/ui/button';
import CallButton from '../channels/CallButton.vue';
import { t } from '@/i18n';
const props = defineProps<{ title: string; data: Record<string, unknown>; companyId?: number | null; companyName?: string | null; recordId?: number | null }>();
const emit = defineEmits<{ 'open-record': [id: number] }>();
const text = (key: string) => typeof props.data[key] === 'string' ? String(props.data[key]) : '';
const position = computed(() => text('position') || text('job_title'));
</script>
<template>
  <section class="rounded-lg border border-border p-4">
    <p class="text-xs text-muted-foreground">{{ t('Контактное лицо') }}</p><h3 class="font-semibold">{{ title }}</h3>
    <p v-if="position" class="text-sm">{{ position }}</p>
    <Button
      v-if="companyId"
      type="button"
      variant="link"
      size="xs"
      class="mt-2 h-auto justify-start whitespace-normal border-0 p-0 text-left text-sm font-normal underline"
      @click="emit('open-record', companyId)"
    >{{ t('Работает в:') }} {{ companyName || t('компания #{v0}', { v0: companyId }) }}</Button>
    <p v-if="text('phone')" class="mt-2 flex flex-wrap items-center gap-2 text-sm">{{ t('Телефон:') }} {{ text('phone') }}<CallButton v-if="recordId" :record-id="recordId" :phone="text('phone')" /></p><p v-if="text('email')" class="text-sm">Email: {{ text('email') }}</p>
  </section>
</template>
