<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { req } from '../http';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { confirmAction } from '@/lib/action-help';
import { t } from '@/i18n';

const NO_TEMPLATE = '__none__';

interface ReplyTemplate { id: number; name: string; body: string }
const props = defineProps<{ currentText: () => string; disabled?: boolean }>();
const emit = defineEmits<{ insert: [text: string] }>();
const templates = ref<ReplyTemplate[]>([]);
const selectedId = ref('');
const open = ref(false);
const editingId = ref<number | null>(null);
const name = ref('');
const body = ref('');
const busy = ref(false);
const error = ref('');
async function load(): Promise<void> {
  try { templates.value = await req<ReplyTemplate[]>('/api/mail/reply-templates'); }
  catch (cause) { error.value = cause instanceof Error ? cause.message : t('Не удалось загрузить шаблоны'); }
}
function edit(existing = false): void {
  const selected = existing ? templates.value.find((template) => template.id === Number(selectedId.value)) : null;
  editingId.value = selected?.id ?? null;
  name.value = selected?.name ?? '';
  body.value = selected?.body ?? props.currentText().slice(0, 20000);
  error.value = ''; open.value = true;
}
function insert(): void {
  const selected = templates.value.find((template) => template.id === Number(selectedId.value));
  if (selected) emit('insert', selected.body);
}
async function save(): Promise<void> {
  busy.value = true; error.value = '';
  try {
    const saved = await req<ReplyTemplate>('/api/mail/reply-templates' + (editingId.value ? '/' + editingId.value : ''),
      { method: editingId.value ? 'PUT' : 'POST', body: JSON.stringify({ name: name.value, body: body.value }) });
    await load(); selectedId.value = String(saved.id); open.value = false;
  } catch (cause) { error.value = cause instanceof Error ? cause.message : t('Не удалось сохранить шаблон'); }
  finally { busy.value = false; }
}
async function remove(): Promise<void> {
  if (!editingId.value || !(await confirmAction(t('Удалить шаблон ответа?'), { effect: t('Шаблон исчезнет из вашего списка.'), scope: t('Только ваш шаблон. Письма и черновики не меняются.'), undo: t('Создайте шаблон заново.') }))) return;
  busy.value = true;
  try { await req('/api/mail/reply-templates/' + editingId.value, { method: 'DELETE' }); await load(); selectedId.value = ''; open.value = false; }
  catch (cause) { error.value = cause instanceof Error ? cause.message : t('Не удалось удалить шаблон'); }
  finally { busy.value = false; }
}
function onSelectTemplate(v: unknown): void {
  if (typeof v !== 'string') return;
  selectedId.value = v === NO_TEMPLATE ? '' : v;
}
onMounted(load);
</script>

<template>
  <div class="space-y-1">
    <div class="flex flex-wrap items-center gap-2">
      <Select :model-value="selectedId || NO_TEMPLATE" :disabled="disabled || busy" @update:model-value="onSelectTemplate">
        <SelectTrigger class="h-8 min-w-40 flex-1" :aria-label="t('Шаблон ответа')">
          <SelectValue :placeholder="t('Шаблон ответа')" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem :value="NO_TEMPLATE">{{ t('Шаблон ответа') }}</SelectItem>
          <SelectItem v-for="template in templates" :key="template.id" :value="String(template.id)">{{ template.name }}</SelectItem>
        </SelectContent>
      </Select>
      <Button variant="outline" size="sm" :disabled="disabled || !selectedId || busy" @click="insert">{{ t('Вставить в начало') }}</Button>
      <Button variant="ghost" size="sm" :disabled="disabled || busy" @click="edit()">{{ t('Новый') }}</Button>
      <Button v-if="selectedId" variant="ghost" size="sm" :disabled="disabled || busy" @click="edit(true)">{{ t('Изменить') }}</Button>
    </div>
    <p v-if="error && !open" role="alert" class="text-xs text-destructive">{{ error }} <Button type="button" variant="link" size="xs" class="h-auto p-0 text-destructive underline" @click="load">{{ t('Повторить') }}</Button></p>
    <Dialog v-model:open="open"><DialogContent class="max-w-2xl">
      <DialogHeader><DialogTitle>{{ editingId ? t('Изменить шаблон ответа') : t('Новый шаблон ответа') }}</DialogTitle><DialogDescription>{{ t('Шаблон виден только вам. При вставке текст добавляется к письму, отправка выполняется отдельно.') }}</DialogDescription></DialogHeader>
      <label class="space-y-1 text-sm"><span>{{ t('Название') }}</span><input v-model="name" maxlength="100" :disabled="busy" class="h-9 w-full rounded border bg-background px-2" /></label>
      <label class="space-y-1 text-sm"><span>{{ t('Текст ответа') }}</span><textarea v-model="body" maxlength="20000" rows="10" :disabled="busy" class="w-full rounded border bg-background p-2" /></label>
      <p v-if="error" role="alert" class="text-sm text-destructive">{{ error }}</p>
      <div class="flex justify-between gap-2"><Button v-if="editingId" variant="destructive" :disabled="busy" @click="remove">{{ t('Удалить') }}</Button><span v-else />
        <Button :disabled="busy || !name.trim() || !body.trim()" @click="save">{{ t('Сохранить шаблон') }}</Button></div>
    </DialogContent></Dialog>
  </div>
</template>
