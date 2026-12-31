<script setup lang="ts">
import { computed } from 'vue';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { groupKeyTools, toggleKeyTools, type KeyTool, type KeyToolGroup } from './key-tools';
import { t as tr } from '@/i18n';

// Сгруппированные чекбоксы инструментов MCP-ключа — одни и для нового ключа,
// и для правки выданного. Состояние держит родитель (v-model).

const props = defineProps<{ tools: KeyTool[]; modelValue: string[]; disabled?: boolean }>();
const emit = defineEmits<{ 'update:modelValue': [value: string[]] }>();

const groups = computed(() => groupKeyTools(props.tools));
const isOn = (name: string): boolean => props.modelValue.includes(name);
const groupFull = (group: KeyToolGroup): boolean => group.tools.every(t => isOn(t.name));

function toggleGroup(group: KeyToolGroup): void {
  emit('update:modelValue', toggleKeyTools(props.modelValue, group.tools.map(t => t.name), !groupFull(group)));
}
function toggleTool(name: string, on: boolean): void {
  emit('update:modelValue', toggleKeyTools(props.modelValue, [name], on));
}
</script>

<template>
  <div class="max-h-96 space-y-4 overflow-y-auto">
    <fieldset v-for="group in groups" :key="group.key" class="space-y-2">
      <legend class="flex w-full items-center gap-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        <span class="flex-1">{{ group.name }} · {{ group.tools.filter(t => isOn(t.name)).length }} {{ tr('из') }} {{ group.tools.length }}</span>
        <Button
          type="button"
          variant="link"
          size="xs"
          class="min-h-6 h-auto px-1 py-0.5 text-xs font-normal normal-case tracking-normal underline"
          :disabled="disabled"
          @click="toggleGroup(group)"
        >
          {{ groupFull(group) ? tr('Снять группу') : tr('Выбрать группу') }}
        </Button>
      </legend>
      <label v-for="tool in group.tools" :key="tool.name" class="flex cursor-pointer items-start gap-2 text-sm">
        <Checkbox :model-value="isOn(tool.name)" :disabled="disabled" :aria-label="tool.name" @update:model-value="toggleTool(tool.name,$event===true)" />
        <span class="min-w-0"><span class="block font-mono text-xs">{{ tool.name }}<span v-if="!tool.readOnly" class="ml-1.5 font-sans text-xs font-medium text-status-warning-fg">{{ tr('изменяет') }}</span></span><span class="text-xs text-muted-foreground">{{ tool.description }}</span></span>
      </label>
    </fieldset>
  </div>
</template>
