<script setup lang="ts">
// Подраздел «Календари» раздела Настройки: подключение внешних календарей
// (Google, Outlook/Microsoft 365, Яндекс, CalDAV, ICS). Тот же блок, что и в
// диалоге у виджета календаря — общий компонент, чтобы поведение не расходилось.
import CalendarAccountsManager from '../../calendar/CalendarAccountsManager.vue';
</script>

<template>
  <CalendarAccountsManager />
</template>
