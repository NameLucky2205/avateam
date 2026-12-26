<script setup lang="ts">
// Полоса «Клиента нет в ERP» над таблицей «Счета» и «Клиенты» (жучок №222).
// Группа таких счетов стоит под всеми остальными, а таблица показывает первые
// сто строк — ни группы, ни её кнопок QA не нашёл. Полоса видна сразу, с
// числами по всем счетам и теми же действиями: завести клиентов, убрать дубли.
import { computed } from 'vue';
import { Button } from '@/components/ui/button';
import { plural, type OrphanSummary } from './home-model';
import { compactMoney } from './home-view';
import { t } from '@/i18n';

const props = defineProps<{
  summary: OrphanSummary;
  /** Вкладка «Клиенты»: этих клиентов в ней нет — кнопка ведёт к их счетам. */
  onClientsTab: boolean;
  /** «Завести клиентов из 1С» есть, только когда 1С подключена. */
  onecConfigured: boolean;
}>();
const waiting = computed(() => props.summary.currencies
  ? props.summary.currencies.map(part => compactMoney(part.debt, part.currency)).join(' · ')
  : props.summary.debt >= 0.5 ? compactMoney(props.summary.debt) : '');
const emit = defineEmits<{ show: []; parties: []; duplicates: [] }>();
</script>

<template>
  <div class="wh-orphans" role="region" :aria-label="t('Клиента нет в ERP')">
    <p>
      <b>{{ t('Клиента нет в ERP') }}</b>
      · {{ plural(summary.invoices, t('счёт'), t('счёта'), t('счетов')) }} · {{ plural(summary.clients, t('клиент'), t('клиента'), t('клиентов')) }} {{ t('из 1С') }} <template v-if="waiting"> {{ t('· ждём') }} {{ waiting }}</template>
      <span class="wh-muted"> {{ t('ИНН из 1С не нашёлся среди клиентов ERP или у него несколько карточек — кроме администратора, эти счета никто не видит.') }} <template v-if="onClientsTab">{{ t('В этой вкладке только клиенты из ERP.') }}</template>
      </span>
    </p>
    <div class="acts">
      <Button type="button" variant="outline" size="sm" @click="emit('show')">{{ onClientsTab ? t('Показать их счета') : t('Показать группу') }}</Button>
      <Button v-if="onecConfigured" type="button" variant="outline" size="sm" @click="emit('parties')">{{ t('Завести клиентов из 1С') }}</Button>
      <Button type="button" variant="outline" size="sm" @click="emit('duplicates')">{{ t('Дубли клиентов') }}</Button>
    </div>
  </div>
</template>
