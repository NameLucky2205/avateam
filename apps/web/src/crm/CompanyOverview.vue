<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { req } from '../http';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { t, intlLocale } from '@/i18n';
interface Linked { id: number; title: string; objectTypeKey: string; statusName: string | null; open: boolean; dueAt: string | null; position?: string | null; email?: string | null; }
interface OverviewInvoice { id: number; number: string; amount: number | null; paid: number | null; currency: string | null; caseId?: number | null; }
interface OverviewActivity { kind: string; id: number; recordId?: number; text?: string | null; title?: string; recordTitle?: string; createdAt: string; }
interface Overview { records: Linked[]; invoices: OverviewInvoice[]; debt: Array<{ currency: string; amount: number; unknown: number; reconcile: number }>; activity: OverviewActivity[]; truncated: boolean; scopeNote: string; }
const props = defineProps<{ recordId: number }>();
const emit = defineEmits<{ 'open-record': [id: number] }>();
const data = ref<Overview | null>(null); const loading = ref(false); const error = ref(''); let generation = 0;
const categories = [{ key: 'deal', name: t('Сделки') }, { key: 'contract', name: t('Договоры') }, { key: 'project', name: t('Проекты') }, { key: 'ticket', name: t('Обращения') }, { key: 'task', name: t('Задачи') }, { key: 'contact', name: t('Контакты компании') }];
const sections = computed(() => categories.map(category => ({ ...category, rows: data.value?.records.filter(row => row.objectTypeKey === category.key) ?? [] })));
const money = (value: number | null) => value == null ? '—' : value.toLocaleString(intlLocale(), { maximumFractionDigits: 2 });
const activityRecordId = (item: OverviewActivity): number | null => (item.kind === 'record' ? item.id : (item.recordId ?? null));
async function load() {
  const current = ++generation; loading.value = true; error.value = ''; data.value = null;
  try { const result = await req<Overview>(`/api/crm/companies/${props.recordId}/overview`); if (current === generation) data.value = result; }
  catch (e) { if (current === generation) error.value = e instanceof Error ? e.message : t('Не удалось загрузить обзор компании'); }
  finally { if (current === generation) loading.value = false; }
}
watch(() => props.recordId, load, { immediate: true });
</script>
<template>
  <div class="space-y-4">
    <div class="flex items-center justify-between"><h3 class="font-semibold">{{ t('Компания · обзор 360°') }}</h3><Button type="button" size="sm" variant="outline" :disabled="loading" @click="load">{{ t('Обновить') }}</Button></div>
    <p v-if="loading" role="status" class="text-sm">{{ t('Загружаем связанные записи, счета и активность…') }}</p>
    <Banner v-if="error" tone="danger">{{ error }}</Banner>
    <template v-if="data">
      <p class="text-xs text-muted-foreground">{{ data.scopeNote }}</p>
      <Banner v-if="data.truncated" tone="warning">{{ t('Обзор ограничен: показана часть записей. Уточните выборку в соответствующем разделе.') }}</Banner>
      <div class="grid gap-2 sm:grid-cols-2">
        <section v-for="group in data.debt" :key="group.currency" class="rounded-lg border border-border p-3">
          <p class="text-xs text-muted-foreground">{{ t('Дебиторская задолженность ·') }} {{ group.currency }}</p><strong class="tabular-nums">{{ money(group.amount) }}</strong>
          <p v-if="group.unknown" class="text-xs tabular-nums">{{ t('Сумма неизвестна по') }} {{ group.unknown }} {{ t('счетам') }}</p>
          <p v-if="group.reconcile" class="text-xs tabular-nums">{{ t('Отдельно сверить с 1С:') }} {{ money(group.reconcile) }}</p>
        </section>
      </div>
      <section v-for="section in sections" :key="section.key" class="rounded-lg border border-border p-3">
        <h4 class="mb-2 text-sm font-medium">{{ section.name }} · {{ section.rows.length }}<span v-if="section.key === 'task'"> {{ t('· открыто') }} {{ section.rows.filter(row => row.open).length }}</span></h4>
        <p v-if="!section.rows.length" class="text-xs text-muted-foreground">{{ t('Нет доступных связанных записей') }}</p>
        <Button
          v-for="row in section.rows"
          :key="row.id"
          type="button"
          variant="ghost"
          size="sm"
          class="block h-auto w-full rounded-none border-x-0 border-b-0 border-t border-border px-1.5 py-2 text-left text-sm font-normal whitespace-normal hover:text-primary motion-safe:active:translate-y-0"
          @click="emit('open-record', row.id)"
        >
          #{{ row.id }} {{ row.title }} <span class="text-xs text-muted-foreground">{{ row.statusName }}<template v-if="row.position"> · {{ row.position }}</template></span>
        </Button>
      </section>
      <section class="rounded-lg border border-border p-3"><h4 class="mb-2 text-sm font-medium">{{ t('Счета ·') }} {{ data.invoices.length }}</h4>
        <p v-if="!data.invoices.length" class="text-xs text-muted-foreground">{{ t('Нет доступных счетов') }}</p>
        <template v-for="invoice in data.invoices" :key="invoice.id">
          <Button
            v-if="invoice.caseId != null"
            type="button"
            variant="ghost"
            size="sm"
            class="block h-auto w-full rounded-none border-x-0 border-b-0 border-t border-border px-1.5 py-1.5 text-left text-sm font-normal tabular-nums whitespace-normal hover:text-primary motion-safe:active:translate-y-0"
            @click="emit('open-record', invoice.caseId)"
          >№ {{ invoice.number || invoice.id }} · {{ money(invoice.amount) }} {{ invoice.currency }} {{ t('· оплачено') }} {{ money(invoice.paid) }}</Button>
          <p v-else class="py-1 text-sm tabular-nums">№ {{ invoice.number || invoice.id }} · {{ money(invoice.amount) }} {{ invoice.currency }} {{ t('· оплачено') }} {{ money(invoice.paid) }}</p>
        </template>
      </section>
      <section class="rounded-lg border border-border p-3"><h4 class="mb-2 text-sm font-medium">{{ t('Последняя активность') }}</h4>
        <p v-if="!data.activity.length" class="text-xs text-muted-foreground">{{ t('Нет доступной активности') }}</p>
        <template v-for="(activity, index) in data.activity" :key="index">
          <Button
            v-if="activityRecordId(activity) != null"
            type="button"
            variant="ghost"
            size="sm"
            class="block h-auto w-full rounded-none border-x-0 border-b-0 border-t border-border px-1.5 py-2 text-left text-sm font-normal whitespace-normal hover:text-primary motion-safe:active:translate-y-0"
            @click="emit('open-record', activityRecordId(activity)!)"
          ><time class="text-xs text-muted-foreground">{{ new Date(activity.createdAt).toLocaleString(intlLocale()) }}</time> · {{ activity.title || activity.recordTitle }}<span v-if="activity.text" class="block whitespace-pre-line text-foreground">{{ activity.text.slice(0, 250) }}</span></Button>
          <p v-else class="border-t border-border py-2 text-sm"><time class="text-xs text-muted-foreground">{{ new Date(activity.createdAt).toLocaleString(intlLocale()) }}</time> · {{ activity.title || activity.recordTitle }}<span v-if="activity.text" class="block whitespace-pre-line">{{ activity.text.slice(0, 250) }}</span></p>
        </template>
      </section>
    </template>
  </div>
</template>
