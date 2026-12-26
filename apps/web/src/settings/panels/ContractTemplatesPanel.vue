<script setup lang="ts">
/**
 * «Настройки → Шаблоны документов → Договоры Word»: обёртка над TemplatesSettings.
 *
 * Шаблон — настоящий файл Word от юриста с полями {{…}}: оформление
 * сохраняется, версии неизменяемы. Менять — владелец и администратор,
 * смотреть — все сотрудники.
 */
import { computed, onMounted, ref } from 'vue';
import { currentUser } from '../../auth';
import { api } from '../../api';
import TemplatesSettings from '../../documents/templates/TemplatesSettings.vue';
import { t as tr } from '@/i18n';

const objectTypes = ref<Array<{ key: string; name: string }>>([]);
const canManage = computed(() => currentUser.value?.role === 'owner' || currentUser.value?.role === 'admin');

onMounted(async () => {
  try {
    objectTypes.value = (await api.objectTypes()).filter((t) => t.base === 'task').map((t) => ({ key: t.key, name: t.name }));
  } catch {
    objectTypes.value = [{ key: 'contract', name: tr('Договор') }, { key: 'deal', name: tr('Сделка') }];
  }
});
</script>

<template>
  <TemplatesSettings :can-manage="canManage" :object-types="objectTypes" />
</template>
