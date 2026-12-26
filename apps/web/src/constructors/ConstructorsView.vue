<script setup lang="ts">
import { computed, onMounted, ref, defineAsyncComponent } from 'vue';
import { req } from '../http';
import { Banner } from '@/components/ui/banner';
import { SegmentedControl, type SegmentedOption } from '@/components/ui/segmented-control';
import { t as tr } from '@/i18n';

// Конструкторы открываются по вкладкам и поодиночке: держать все четырнадцать
// в главном куске сборки незачем — в них заходят из настроек и по одному.
const FieldConstructor = defineAsyncComponent(() => import('./FieldConstructor.vue'));
const StatusConstructor = defineAsyncComponent(() => import('./StatusConstructor.vue'));
const ButtonConstructor = defineAsyncComponent(() => import('./ButtonConstructor.vue'));
const PermissionsConstructor = defineAsyncComponent(() => import('./PermissionsConstructor.vue'));

import { GlassIcon } from '@/components/icons';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

// --- типы ответов API ---
interface ObjectTypeLite {
  id: number;
  key: string;
  name: string;
  base: string;
}

type Tab = 'fields' | 'statuses' | 'buttons' | 'permissions';

// --- состояние ---
const types = ref<ObjectTypeLite[]>([]);
const selectedKey = ref('');
const tab = ref<Tab>('fields');
const loading = ref(false);
const error = ref('');

const SUBTAB_OPTIONS: readonly SegmentedOption<Tab>[] = [
  { value: 'fields', label: tr('Поля') },
  { value: 'statuses', label: tr('Статусы') },
  { value: 'buttons', label: tr('Кнопки') },
  { value: 'permissions', label: tr('Права') },
];

function message(e: unknown): string {
  return e instanceof Error ? e.message : tr('Непредвиденная ошибка');
}

async function loadTypes(): Promise<void> {
  loading.value = true;
  error.value = '';
  try {
    types.value = await req<ObjectTypeLite[]>('/api/object-types?includeAll=1');
    if (!selectedKey.value && types.value[0]) {
      selectedKey.value = types.value[0].key;
    }
  } catch (e) {
    error.value = message(e);
  } finally {
    loading.value = false;
  }
}
onMounted(loadTypes);

const selectedType = computed<ObjectTypeLite | null>(
  () => types.value.find((t) => t.key === selectedKey.value) ?? null
);


</script>

<template>
  <div class="mb-4 flex flex-wrap items-center gap-3">
    <h2 class="flex items-center gap-2.5 text-lg font-semibold">
      <GlassIcon name="settings" :size="24" /> {{ tr('Настройка') }} </h2>
    <div class="flex-1"></div>
    <div class="flex items-center gap-2">
      <span class="text-xs text-muted-foreground">{{ tr('Тип объекта') }}</span>
      <Select :model-value="selectedKey" @update:model-value="selectedKey = ($event as string) ?? ''">
        <SelectTrigger class="h-8 w-52 text-sm">
          <SelectValue placeholder="—" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem v-for="t in types" :key="t.key" :value="t.key">{{ t.name }}</SelectItem>
        </SelectContent>
      </Select>
    </div>
  </div>

  <Banner v-if="error" tone="danger">{{ error }}</Banner>

  <template v-else>
    <div class="mb-4">
      <SegmentedControl
        v-model="tab"
        :options="SUBTAB_OPTIONS"
        mode="tab"
        size="default"
        :aria-label="tr('Раздел настройки типа объекта')"
      />
    </div>

    <!-- Метамодель — в контексте выбранного типа объекта. Аккаунт-уровневые
         конструкторы (команды, справочники, вебхуки, ИИ и т.д.) переехали в
         раздел «Настройки» → «Управление аккаунтом». -->
    <template v-if="selectedType">
      <FieldConstructor v-if="tab === 'fields'" :key="`f-${selectedKey}`" :object-type-key="selectedKey" />
      <StatusConstructor v-else-if="tab === 'statuses'" :key="`s-${selectedKey}`" :object-type-key="selectedKey" />
      <ButtonConstructor v-else-if="tab === 'buttons'" :key="`b-${selectedKey}`" :object-type-key="selectedKey" />
      <PermissionsConstructor v-else-if="tab === 'permissions'" :key="`p-${selectedKey}`" :object-type-key="selectedKey" />
    </template>

    <div v-else-if="!loading" class="rounded-card border bg-card p-10 text-center text-sm text-muted-foreground shadow-card"> {{ tr('Типов объектов нет') }} </div>
  </template>
</template>
