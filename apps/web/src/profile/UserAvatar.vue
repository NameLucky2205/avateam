<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { holidayBadge } from '../holidays/state';
import { currentUser } from '../auth';
import { req } from '../http';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import {
  avatarSession, isUserAvatarUrl, loadUserAvatar, rememberUserAvatar, userAvatarProfile,
} from './user-avatar-state';

const props = defineProps<{ userId: number; name: string; avatarUrl?: string | null; avatarVersion?: number; fixedSize?: number; holidayIcon?: string }>();
// Обычный размер задаёт место использования (size-7/size-8 и т. д.).
// Только предпросмотр редактора передаёт фиксированный размер отдельно.
const avatarStyle = computed(() => props.fixedSize === undefined ? undefined : {
  width: `${props.fixedSize}px`, height: `${props.fixedSize}px`,
});
const source = ref('');
const initials = computed(() => props.name.trim().split(/\s+/u).slice(0, 2).map((part) => part[0] ?? '').join('').toUpperCase() || '?');
watch(() => [props.userId, props.avatarUrl, props.avatarVersion] as const, ([userId, avatarUrl, avatarVersion]) => {
  if (avatarUrl !== undefined) rememberUserAvatar({ userId, avatarUrl, avatarVersion: avatarVersion ?? 0 });
}, { immediate: true });
const profileUrl = computed(() => userAvatarProfile(props.userId)?.avatarUrl ?? null);
const profileVersion = computed(() => userAvatarProfile(props.userId)?.avatarVersion ?? 0);
watch(() => [profileUrl.value, profileVersion.value, currentUser.value?.id, avatarSession.value] as const, async ([url, version, userId], _old, onCleanup) => {
  source.value = '';
  if (!url || userId == null || !isUserAvatarUrl(props.userId, url)) return;
  let stale = false;
  onCleanup(() => { stale = true; });
  try {
    const src = await loadUserAvatar(url, () => req<Blob>(url, { redirect: 'error', cache: 'no-store' }, { timeoutMs: 10_000 }, 'blob'), version);
    if (!stale) source.value = src;
  } catch {
    // Фото — дополнение к имени: при недоступности оставляем узнаваемые инициалы.
    if (!stale) source.value = '';
  }
}, { immediate: true });
</script>

<template>
  <Avatar :style="avatarStyle" :holiday-icon="holidayIcon ?? (fixedSize ? '' : holidayBadge(userId))">
    <AvatarImage v-if="source" :src="source" :alt="name" class="rounded-full object-cover" />
    <AvatarFallback style="font-size: inherit">{{ initials }}</AvatarFallback>
  </Avatar>
</template>
