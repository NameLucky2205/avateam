<script setup lang="ts">
// Кто это: человек — кружок с буквами своего цвета, агент — квадрат с роботом,
// автор из GitLab без учётки в ERP — квадрат со значком GitLab. Размер и кегль
// задаёт место использования классом.
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Bot, GitMerge } from '@/components/icons';
import { avatarTone, initials } from './board-avatars';

withDefaults(defineProps<{ name: string; kind?: 'person' | 'agent' | 'integration' }>(), { kind: 'person' });
</script>

<template>
  <Avatar v-if="kind === 'person'" class="font-semibold">
    <AvatarFallback :tone="avatarTone(name)" class="font-semibold [font-size:inherit]">{{ initials(name) }}</AvatarFallback>
  </Avatar>
  <Avatar v-else class="rounded-md">
    <AvatarFallback :tone="4" class="rounded-md">
      <Bot v-if="kind === 'agent'" class="size-1/2" />
      <GitMerge v-else class="size-1/2" />
    </AvatarFallback>
  </Avatar>
</template>
