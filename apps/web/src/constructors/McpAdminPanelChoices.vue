<script setup lang="ts">
import { computed, ref } from 'vue';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { t } from '@/i18n';

const props = defineProps<{
  label: string;
  options: { id: number; name: string }[];
  disabled: boolean;
}>();
const selected = defineModel<number[]>({ required: true });
const search = ref('');
const choices = computed(() => {
  const all = new Map(props.options.map(option => [option.id, option]));
  // Отдел или пользователь мог исчезнуть из справочника после настройки доступа.
  for (const id of selected.value) {
    if (!all.has(id)) all.set(id, { id, name: t('Недоступно · №') + id });
  }
  const query = search.value.toLowerCase().trim();
  return [...all.values()].filter(item => item.name.toLowerCase().includes(query));
});

function toggle(id: number, checked: boolean) {
  selected.value = checked ? [...selected.value, id] : selected.value.filter(value => value !== id);
}
</script>

<template>
  <fieldset class="min-w-0 space-y-2">
    <legend class="text-sm font-medium">{{ label }} · {{ selected.length }}</legend>
    <Input v-if="options.length > 8" v-model="search" type="search" :placeholder="t('Поиск')" :aria-label="t('Поиск · ') + label" />
    <div class="max-h-48 space-y-1 overflow-y-auto p-0.5">
      <label v-for="item in choices" :key="item.id" class="flex cursor-pointer items-center gap-2 text-sm">
        <Checkbox
          :model-value="selected.includes(item.id)" :disabled="disabled" :aria-label="label + ' · ' + item.name"
          @update:model-value="toggle(item.id, $event === true)"
        />
        <span class="min-w-0 break-words">{{ item.name }}</span>
      </label>
      <p v-if="!choices.length" class="text-sm text-muted-foreground">{{ search ? t('Совпадений нет') : t('Список пуст') }}</p>
    </div>
  </fieldset>
</template>
