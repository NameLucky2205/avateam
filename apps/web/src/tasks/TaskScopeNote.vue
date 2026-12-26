<script setup lang="ts">
// Пометка среза задач прямо над списком.
//
// По умолчанию в «Задачах» выбран срез «Мои задачи» — только где я исполнитель.
// Переключатель стоит в шапке приложения, а в самом списке об этом не было ни
// слова: человек видел 112 задач из пяти тысяч и считал, что остальных нет
// (жучок №133). Пишем срез словами рядом со счётчиком и даём снять его одним
// нажатием.
import { computed } from 'vue';
import { Button } from '@/components/ui/button';
import { currentUser } from '../auth';
import { setTaskViewScope, taskViewScope } from './task-view-scope';
import { t } from '@/i18n';

const mode = computed(() => taskViewScope.value.mode);
/** «Все задачи» доступны сотрудникам; клиенту снимать срез некуда. */
const canShowAll = computed(() => currentUser.value != null && currentUser.value.isStaff !== false);
const label = computed(() => {
  switch (mode.value) {
    case 'user':
      return t('Показаны задачи выбранного сотрудника');
    case 'created':
      return t('Показаны задачи, где вы постановщик');
    case 'watching':
      return t('Показаны задачи, за которыми вы наблюдаете');
    default:
      return t('Показаны только ваши задачи — где вы исполнитель');
  }
});
</script>

<template>
  <span
    v-if="mode !== 'all'"
    class="inline-flex items-center gap-1.5 rounded-md border border-status-warning-border bg-status-warning-bg px-2 py-0.5 text-xs text-status-warning-fg"
    data-task-scope-note
  >
    {{ label }}
    <Button
      v-if="canShowAll"
      type="button"
      variant="link"
      size="xs"
      class="h-auto min-h-6 px-0 py-0 text-xs text-[var(--color-accent-text)] underline-offset-2"
      @click="setTaskViewScope({ mode: 'all' })"
    >{{ t('Показать все') }}</Button>
  </span>
</template>
