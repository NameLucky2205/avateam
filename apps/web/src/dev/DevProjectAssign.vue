<script setup lang="ts">
// «Указать продукт» (GitLab #389): вложить проект в продукт или объявить внешним, не уходя со
// списка. Остальные настройки проекта не трогаем: берём их с сервера и меняем одно поле.
import { computed, ref, watch } from 'vue';
import { api } from '../api';
import type { ProjectCodeSettings } from '../api/boards';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Loader2 } from '@/components/icons';
import { toast } from '@/components/ui/sonner';
import { avatarColor } from './board-avatars';
import { payloadOf, toInput } from './project-code';
import { t } from '@/i18n';

const props = defineProps<{ project: { id: number; title: string } | null; products: ReadonlyArray<{ id: number; title: string }> }>();
const emit = defineEmits<{ (e: 'close'): void; (e: 'saved'): void; (e: 'open-settings', id: number): void }>();

const settings = ref<ProjectCodeSettings | null>(null);
const error = ref('');
const picked = ref<number | 'external' | null>(null);
const saving = ref(false);
let request = 0;
async function load(): Promise<void> {
  const project = props.project;
  const current = ++request;
  settings.value = null;
  error.value = '';
  picked.value = null;
  if (!project) return;
  try {
    const result = await api.boards.projectCode(project.id);
    if (current === request) settings.value = result;
  } catch (e) {
    if (current === request) error.value = e instanceof Error && e.message ? e.message : t('Не удалось открыть настройки проекта');
  }
}
watch(() => props.project?.id, () => { void load(); }, { immediate: true });

const choices = computed(() => props.products.filter((p) => p.id !== props.project?.id));
const locked = computed(() => settings.value !== null && settings.value.canManage !== true);

async function save(): Promise<void> {
  const { project } = props;
  if (!project || !settings.value || picked.value === null || saving.value) return;
  saving.value = true;
  error.value = '';
  try {
    const now = toInput(settings.value);
    await api.boards.saveProjectCode(project.id, payloadOf(picked.value === 'external' ? { ...now, kind: 'external', isProduct: false } : { ...now, parentId: picked.value }));
    toast.success(picked.value === 'external' ? t('«{v0}» теперь внешний проект', { v0: project.title }) : t('«{v0}» входит в продукт «{v1}»', { v0: project.title, v1: choices.value.find((p) => p.id === picked.value)?.title }));
    emit('saved');
    emit('close');
  } catch (e) {
    error.value = e instanceof Error && e.message ? e.message : t('Не удалось сохранить');
  } finally {
    saving.value = false;
  }
}
const option = 'flex h-auto w-full justify-start gap-2.5 rounded-lg border px-3 py-2.5 text-left text-sm font-normal shadow-none focus-visible:focus-ring-inset motion-safe:active:translate-y-0';
</script>

<template>
  <Dialog :open="project !== null" @update:open="(v) => { if (!v) emit('close'); }">
    <DialogContent class="max-w-md" data-test="assign-product">
      <DialogHeader>
        <DialogTitle>{{ t('Продукт для «') }}{{ project?.title }}»</DialogTitle>
        <DialogDescription>{{ t('Задачи проекта смогут попадать в релизы этого продукта, а проект встанет под ним в списке.') }}</DialogDescription>
      </DialogHeader>

      <p v-if="locked" class="text-sm text-muted-foreground">{{ t('Менять проект может его ответственный или администратор.') }}</p>
      <div v-else-if="!settings && !error" class="flex items-center gap-2 py-4 text-sm text-muted-foreground"><Loader2 class="size-4 animate-spin" /> {{ t('Открываем настройки…') }}</div>
      <div v-else-if="settings" role="radiogroup" :aria-label="t('Продукт')" class="grid max-h-[50vh] gap-2 overflow-y-auto p-0.5">
        <Button
          v-for="p in choices"
          :key="p.id"
          type="button"
          variant="outline"
          size="default"
          role="radio"
          :selected="picked === p.id"
          :aria-checked="picked === p.id"
          :data-test="`assign-${p.id}`"
          :class="option"
          @click="picked = p.id"
        >
          <span class="size-2 shrink-0 rounded-full" :style="{ background: avatarColor(p.title) }" aria-hidden="true" /><span class="truncate">{{ p.title }}</span>
        </Button>
        <p v-if="!choices.length" class="text-sm text-muted-foreground">{{ t('Продуктов пока нет. Продукт — это проект с отметкой «Сам продукт» в настройках.') }}</p>
        <Button
          type="button"
          variant="outline"
          size="default"
          role="radio"
          :selected="picked === 'external'"
          :aria-checked="picked === 'external'"
          data-test="assign-external"
          :class="[option, 'whitespace-normal']"
          @click="picked = 'external'"
        >
          <span class="min-w-0"><span class="block">{{ t('Внешний проект') }}</span><span class="block text-xs text-muted-foreground">{{ t('Делаем для заказчика, в наш продукт не входит') }}</span></span>
        </Button>
        <Button
          type="button"
          variant="link"
          size="xs"
          class="h-auto justify-self-start whitespace-normal rounded p-0 text-left text-xs font-medium"
          @click="project && emit('open-settings', project.id)"
        > {{ t('Это сам продукт — отметить в настройках') }} </Button>
      </div>
      <p v-if="error" role="alert" class="text-sm text-destructive">{{ error }}</p>

      <DialogFooter>
        <Button type="button" variant="outline" size="default" @click="emit('close')">{{ t('Отмена') }}</Button>
        <Button v-if="!locked" type="button" variant="default" size="default" :disabled="picked === null || saving" data-test="assign-save" @click="save">{{ saving ? t('Сохраняем…') : t('Сохранить') }}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
