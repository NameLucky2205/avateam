<script setup lang="ts">
// Смена собственного пароля (баг-репорт №17).
//
// Текущий пароль спрашиваем не для формальности: сессию оставляют открытой на
// чужой машине, и без него смена пароля стала бы способом отобрать учётку.
import { ref, computed, watch } from 'vue';
import { req } from '../http';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { toast } from '@/components/ui/sonner';
import { Loader2 } from '@/components/icons';
import { t } from '@/i18n';

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ (e: 'update:open', v: boolean): void }>();

const MIN_LEN = 6;

const current = ref('');
const next = ref('');
const repeat = ref('');
/*
 * Завершить другие сессии — по умолчанию да: пароль меняют чаще всего потому,
 * что он мог утечь, и старые входы с ним должны закрыться (жучок №233). Окно
 * обещало «выйти из них можно отдельно», а выйти было негде.
 */
const revokeOthers = ref(true);
const busy = ref(false);

watch(() => props.open, (v) => {
  if (!v) { current.value = ''; next.value = ''; repeat.value = ''; revokeOthers.value = true; }
});

/** Что мешает сохранить — показываем до нажатия, а не после отказа сервера. */
const problem = computed<string | null>(() => {
  if (!current.value) return t('Введите текущий пароль');
  if (next.value.length < MIN_LEN) return t('Новый пароль — не короче {v0} символов', { v0: MIN_LEN });
  if (next.value === current.value) return t('Новый пароль совпадает с текущим');
  if (repeat.value !== next.value) return t('Повтор не совпадает с новым паролем');
  return null;
});

async function submit(): Promise<void> {
  if (problem.value || busy.value) return;
  busy.value = true;
  try {
    const res = await req<{ ok: true; revokedSessions?: number }>('/api/auth/password', {
      method: 'POST',
      body: JSON.stringify({ current: current.value, next: next.value, revokeOthers: revokeOthers.value }),
    });
    const revoked = res.revokedSessions ?? 0;
    toast.success(revoked > 0 ? t('Пароль изменён, другие сессии завершены: {v0}', { v0: revoked }) : t('Пароль изменён'));
    emit('update:open', false);
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось сменить пароль'));
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <Dialog :open="open" @update:open="(v) => emit('update:open', v)">
    <DialogContent class="sm:max-w-md">
      <DialogHeader>
        <DialogTitle>{{ t('Смена пароля') }}</DialogTitle>
        <DialogDescription> {{ t('Эта вкладка останется в системе. Остальные входы — в «Настройки → Активные сессии».') }} </DialogDescription>
      </DialogHeader>

      <form id="password-change-form" class="space-y-3" @submit.prevent="submit">
        <div class="space-y-1.5">
          <Label for="pw-current" class="text-xs font-semibold uppercase tracking-wide text-muted-foreground"> {{ t('Текущий пароль') }} </Label>
          <Input id="pw-current" v-model="current" type="password" autocomplete="current-password" />
        </div>
        <div class="space-y-1.5">
          <Label for="pw-next" class="text-xs font-semibold uppercase tracking-wide text-muted-foreground"> {{ t('Новый пароль') }} </Label>
          <Input id="pw-next" v-model="next" type="password" autocomplete="new-password" />
        </div>
        <div class="space-y-1.5">
          <Label for="pw-repeat" class="text-xs font-semibold uppercase tracking-wide text-muted-foreground"> {{ t('Повторите новый') }} </Label>
          <Input id="pw-repeat" v-model="repeat" type="password" autocomplete="new-password" />
        </div>
        <label class="flex items-start gap-2 text-sm">
          <input v-model="revokeOthers" type="checkbox" class="mt-0.5 size-4 accent-primary" />
          <span> {{ t('Завершить другие сессии') }} <span class="block text-xs text-muted-foreground"> {{ t('На остальных устройствах придётся войти заново уже с новым паролем.') }} </span>
          </span>
        </label>
        <p v-if="problem && (current || next || repeat)" role="alert" class="text-xs text-destructive">{{ problem }}</p>
      </form>

      <DialogFooter>
        <Button type="button" variant="ghost" :disabled="busy" @click="emit('update:open', false)">{{ t('Отмена') }}</Button>
        <Button type="submit" form="password-change-form" :disabled="problem !== null || busy">
          <Loader2 v-if="busy" class="size-4 animate-spin" />
          {{ t('Сменить пароль') }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
