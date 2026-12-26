<script setup lang="ts">
import { ref } from 'vue';
import { api } from '../api';
import FinanceMonth from './FinanceMonth.vue';
import ControlFindings from './ControlFindings.vue';
import { t } from '@/i18n';

const emit = defineEmits<{ 'open-record': [id: number]; editing: [value: boolean] }>();
defineProps<{ prepareTask?: (title: string) => void }>();
const editing = ref(false);
function setEditing(value: boolean) {
  editing.value = value;
  emit('editing', value);
}
</script>

<template>
  <FinanceMonth :title="t('Контроль')" :read="api.finance.control" :locked="editing" @denied="setEditing(false)">
    <template #default="{ report, reject }">
      <ControlFindings :report="report" :prepare-task="prepareTask" @editing="setEditing" @denied="reject" @open-record="emit('open-record', $event)" />
    </template>
  </FinanceMonth>
</template>
