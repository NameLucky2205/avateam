<script setup lang="ts">
import { computed } from 'vue';
import type { PartyVerification } from '@avateam/shared';
import { Button } from '@/components/ui/button';
import { dateLabel } from './format';
import { t } from '@/i18n';

const props = defineProps<{ verification: PartyVerification; busy: boolean; canEdit: boolean }>();
const emit = defineEmits<{ apply: [] }>();
const differs = computed(() => props.verification.fields.filter(field => field.result === 'differs'));
const RESULT = { match: t('Совпадает'), differs: t('Отличается'), filled: t('Заполнено из реестра'), absent: t('Нет в реестре') } as const;
</script>

<template>
  <div class="dw-callout mt-4" role="status">
    <p class="font-semibold" :class="verification.active ? 'text-status-success-fg' : 'text-destructive'">
      {{ verification.active ? t('Действующая организация') : verification.status }}<template v-if="verification.liquidatedAt"> {{ t('с') }} {{ dateLabel(verification.liquidatedAt) }}</template>
    </p>
    <p class="dw-muted"> {{ t('Зарегистрирована') }} {{ dateLabel(verification.registeredAt) }} {{ t('· данные ЕГРЮЛ на') }} {{ dateLabel(verification.actualAt) }} {{ t('· проверено') }} {{ dateLabel(verification.checkedAt) }}
    </p>
    <p v-if="verification.ceoPost || verification.ceoSince" class="dw-muted"> {{ t('Руководитель по реестру:') }} {{ verification.ceoPost?.toLowerCase() || t('руководитель') }}<template v-if="verification.ceoSince"> {{ t('с') }} {{ dateLabel(verification.ceoSince) }}</template>
    </p>
    <div class="dw-table-scroll mt-3">
      <table class="dw-table">
        <thead><tr><th>{{ t('Реквизит') }}</th><th>{{ t('В карточке') }}</th><th>{{ t('В реестре') }}</th><th>{{ t('Итог') }}</th></tr></thead>
        <tbody>
          <tr v-for="field in verification.fields" :key="field.key">
            <td>{{ field.label }}</td>
            <td>{{ field.current || '—' }}</td>
            <td>{{ field.registry || '—' }}</td>
            <td :class="{ 'text-destructive font-semibold': field.result === 'differs', 'text-status-success-fg': field.result === 'match' }">{{ RESULT[field.result] }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <div v-if="differs.length && canEdit" class="mt-3">
      <Button :disabled="busy" @click="emit('apply')">{{ busy ? t('Обновляем…') : t('Взять из реестра: {v0}', { v0: differs.map(f => f.label.toLowerCase()).join(', ') }) }}</Button>
    </div>
    <p v-else-if="!differs.length" class="mt-2 text-status-success-fg">{{ t('Реквизиты карточки совпадают с реестром.') }}</p>
  </div>
</template>
