<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, useId, watch } from 'vue';
import { Button } from '@/components/ui/button';
import { applyAvatarChange } from '../auth';
import UserAvatar from './UserAvatar.vue';
import { userAvatarApi } from './user-avatar-api';
import type { AvatarProfile } from './user-avatar-state';
import { DEFAULT_AVATAR_CROP, type AvatarCrop } from '@avateam/shared';
import AvatarCropper from './AvatarCropper.vue';
import { t } from '@/i18n';

const props = defineProps<{
  userId: number;
  name: string;
  avatarUrl?: string | null;
  avatarVersion?: number;
  disabled?: boolean;
}>();
const emit = defineEmits<{ changed: [profile: AvatarProfile]; busy: [value: boolean]; pending: [value: boolean] }>();
const inputId = useId();
const fileInput = ref<HTMLInputElement | null>(null);
const selected = shallowRef<File | null>(null);
watch(selected, (file) => emit('pending', file != null), { flush: 'sync' });
const preview = ref<string | null>(null);
const crop = ref<AvatarCrop>({ ...DEFAULT_AVATAR_CROP });
const cropReady = ref(false);
const currentPhoto = ref<string | null>(props.avatarUrl ?? null);
const currentVersion = ref(props.avatarVersion ?? 0);
const operation = ref<'upload' | 'remove' | null>(null);
const busy = computed(() => operation.value != null);
const error = ref('');
const notice = ref('');
let generation = 0;
const MAX_BYTES = 5 * 1024 * 1024;
const TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

function clearSelection() {
  cropReady.value = false; crop.value = { ...DEFAULT_AVATAR_CROP };
  if (preview.value) URL.revokeObjectURL(preview.value);
  preview.value = null; selected.value = null;
  if (fileInput.value) fileInput.value.value = '';
}
function cancelSelection() { clearSelection(); error.value = ''; notice.value = ''; }
function selectFile(event: Event) {
  if (busy.value || props.disabled) return;
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  clearSelection(); error.value = ''; notice.value = '';
  if (!TYPES.has(file.type)) { error.value = t('Выберите изображение JPEG, PNG, WebP или GIF.'); return; }
  if (file.size === 0) { error.value = t('Файл пуст. Выберите другое изображение.'); return; }
  if (file.size > MAX_BYTES) { error.value = t('Размер фото должен быть не больше 5 МБ.'); return; }
  try {
    preview.value = URL.createObjectURL(file);
    selected.value = file;
  } catch { error.value = t('Не удалось открыть фото. Выберите файл ещё раз.'); }
}
async function savePhoto() {
  const file = selected.value;
  if (!file || !cropReady.value || busy.value || props.disabled) return;
  await change('upload', () => userAvatarApi.upload(props.userId, file, crop.value));
}
async function removePhoto() {
  if (!currentPhoto.value || busy.value || props.disabled) return;
  await change('remove', () => userAvatarApi.remove(props.userId));
}
async function change(kind: 'upload' | 'remove', request: () => Promise<AvatarProfile>) {
  const ticket = generation;
  const userId = props.userId;
  operation.value = kind; emit('busy', true); error.value = ''; notice.value = '';
  try {
    const profile = await request();
    if (ticket !== generation || userId !== props.userId) return;
    if (profile.userId !== userId) throw new Error(t('Сервер вернул фото другого пользователя. Повторите попытку.'));
    currentPhoto.value = profile.avatarUrl; currentVersion.value = profile.avatarVersion;
    clearSelection();
    applyAvatarChange(profile);
    emit('changed', profile);
    notice.value = kind === 'upload' ? t('Фото сохранено') : t('Фото удалено');
  } catch (e) {
    if (ticket === generation && userId === props.userId) {
      error.value = e instanceof Error ? e.message : t('Не удалось изменить фото. Повторите попытку.');
    }
  } finally {
    if (ticket === generation) { operation.value = null; emit('busy', false); }
  }
}
watch(() => [props.userId, props.avatarUrl, props.avatarVersion] as const, ([userId, url, version], previous) => {
  if (userId !== previous?.[0]) {
    generation++; clearSelection(); operation.value = null; emit('busy', false);
    error.value = ''; notice.value = '';
  }
  currentPhoto.value = url ?? null; currentVersion.value = version ?? 0;
});
onBeforeUnmount(() => { generation++; clearSelection(); if (busy.value) emit('busy', false); });
</script>

<template>
  <section class="space-y-3" :aria-label="t('Фото пользователя')" :aria-busy="busy">
    <div class="flex flex-wrap items-center gap-4">
      <UserAvatar :user-id="userId" :name="name" :avatar-url="currentPhoto" :avatar-version="currentVersion" :fixed-size="80" class="size-20 shrink-0 text-xl" />
      <div class="min-w-0 flex-1 space-y-2">
        <p class="text-sm font-medium">{{ t('Фото профиля') }}</p>
        <p class="text-xs text-muted-foreground">{{ t('JPEG, PNG, WebP или GIF, до 5 МБ. Фото будет видно коллегам в TeamERP.') }}</p>
        <input :id="inputId" ref="fileInput" type="file" accept="image/jpeg,image/png,image/webp,image/gif" class="sr-only" :aria-label="t('Выбрать фото профиля')" :disabled="busy || disabled" @change="selectFile" />
        <div class="flex flex-wrap gap-2">
          <Button type="button" variant="outline" size="sm" :disabled="busy || disabled" @click="fileInput?.click()">{{ currentPhoto ? t('Изменить фото') : t('Выбрать фото') }}</Button>
          <Button v-if="currentPhoto && !selected" type="button" variant="ghost" size="sm" :disabled="busy || disabled" @click="removePhoto">{{ operation === 'remove' ? t('Удаляем…') : t('Удалить фото') }}</Button>
        </div>
      </div>
    </div>
    <div v-if="selected" class="space-y-2 rounded-md border bg-muted/30 p-3">
      <p class="break-all text-xs text-muted-foreground">{{ selected.name }} {{ t('· Фото ещё не сохранено') }}</p>
      <p v-if="selected.type === 'image/gif'" class="text-xs text-muted-foreground">{{ t('Для GIF сохранится первый кадр.') }}</p>
      <AvatarCropper v-if="preview" :key="preview" :src="preview" :disabled="busy || disabled" @change="crop = $event" @ready="cropReady = $event" />
      <div class="flex flex-wrap gap-2">
        <Button type="button" size="sm" :disabled="busy || disabled || !cropReady" @click="savePhoto">{{ operation === 'upload' ? t('Сохраняем…') : t('Сохранить фото') }}</Button>
        <Button type="button" variant="ghost" size="sm" :disabled="busy || disabled" @click="cancelSelection">{{ t('Отменить выбор') }}</Button>
      </div>
    </div>
    <p v-if="error" class="text-sm text-destructive" role="alert">{{ error }}</p>
    <p v-if="notice" class="text-sm text-muted-foreground" role="status">{{ notice }}</p>
    <p class="text-xs text-muted-foreground">{{ t('Сохранение и удаление фото применяются сразу. Кнопка «Отмена» в карточке не отменяет эти изменения.') }}</p>
  </section>
</template>
