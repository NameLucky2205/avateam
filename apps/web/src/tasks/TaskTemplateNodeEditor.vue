<script setup lang="ts">
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Button } from '@/components/ui/button';
import type { TaskTemplateNode } from './task-settings-api';
const props = withDefaults(defineProps<{ modelValue: TaskTemplateNode; depth?: number }>(), { depth: 0 });
const emit = defineEmits<{ (event: 'update:modelValue', value: TaskTemplateNode): void }>();
function patch(value: Partial<TaskTemplateNode>): void { emit('update:modelValue', { ...props.modelValue, ...value }); }
function child(index: number, value: TaskTemplateNode): void {
  patch({ children: props.modelValue.children.map((node, at) => at === index ? value : node) });
}
</script>

<template>
  <div class="space-y-2 rounded-md border p-3">
    <label class="block text-sm">{{ depth ? 'Название подзадачи' : 'Название задачи' }}<Input :model-value="modelValue.title" maxlength="300" @update:model-value="patch({ title: String($event) })" /></label>
    <label class="block text-sm">Чек-лист — по одному пункту в строке<Textarea :model-value="modelValue.checklist.join('\n')" rows="2" @update:model-value="patch({ checklist: String($event).split('\n') })" /></label>
    <div v-for="(node, index) in modelValue.children" :key="index" class="space-y-1 border-l-2 pl-3">
      <TaskTemplateNodeEditor :model-value="node" :depth="depth + 1" @update:model-value="child(index, $event)" />
      <Button type="button" size="sm" variant="ghost" @click="patch({ children: modelValue.children.filter((_, at) => at !== index) })">Убрать подзадачу из шаблона</Button>
    </div>
    <Button v-if="depth < 10" type="button" size="sm" variant="outline" @click="patch({ children: [...modelValue.children, { title: '', checklist: [], children: [] }] })">Добавить подзадачу</Button>
  </div>
</template>
