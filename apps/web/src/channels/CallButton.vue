<script setup lang="ts">
/**
 * «Позвонить» у телефона клиента (GitLab #290).
 *
 * Было: номер набирают руками на телефоне, исходящий не привязан к записи.
 * Стало: АТС звонит на добавочный сотрудника и соединяет с клиентом; звонок
 * ложится в запись, из которой начат. Кнопки нет, если у сотрудника нет
 * подтверждённого добавочного, — сервер в этом случае всё равно откажет.
 *
 * notify — итог уведомлением, а не строкой рядом: в ячейке списка обращений
 * (AVA-61486) длинное «АТС звонит на ваш добавочный…» сжало бы строку.
 */
import { onBeforeUnmount, ref } from 'vue';
import { api } from '../api';
import { Phone } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/sonner';
import { callStartedText, dialable } from './call-tools';
import { useCallBack } from './use-call-back';
import { t } from '@/i18n';

const props = defineProps<{ recordId: number; phone: string; compact?: boolean; notify?: boolean }>();
const { availability } = useCallBack();
const busy = ref(false);
const message = ref('');
const failed = ref(false);
/** Пока телефон сотрудника звонит, второй вызов того же номера не нужен. */
const COOLDOWN_MS = 15_000;
let timer: ReturnType<typeof setTimeout> | null = null;
onBeforeUnmount(() => { if (timer) clearTimeout(timer); });

async function call(): Promise<void> {
  if (busy.value) return;
  busy.value = true; failed.value = false; message.value = '';
  try {
    const started = await api.callBack(props.recordId, props.phone);
    const text = callStartedText(started.extension);
    if (props.notify) toast.success(text);
    else message.value = text;
    timer = setTimeout(() => { busy.value = false; message.value = ''; }, COOLDOWN_MS);
  } catch (e) {
    failed.value = true; busy.value = false;
    const text = e instanceof Error ? e.message : t('Не удалось начать звонок');
    if (props.notify) toast.error(text);
    else message.value = text;
  }
}
</script>

<template>
  <span v-if="availability?.available && dialable(phone)" class="inline-flex min-w-0 items-center gap-2" data-test="call-button-wrap" @click.stop>
    <Button
      type="button"
      variant="outline"
      size="xs"
      class="h-auto shrink-0 gap-1 px-2 py-1 text-primary shadow-none disabled:pointer-events-auto [&_svg:not(.v5b-glass-icon)]:size-3.5"
      :disabled="busy"
      :title="t('Позвонить через АТС с добавочного {v0}', { v0: availability.extension ?? '' })"
      :aria-label="t('Позвонить {v0}', { v0: phone })"
      data-test="call-button"
      @click="call"
    ><Phone class="size-3.5" aria-hidden="true" /><span v-if="!compact">{{ t('Позвонить') }}</span></Button>
    <span v-if="message" class="min-w-0 text-xs" :class="failed ? 'text-destructive' : 'text-muted-foreground'" :role="failed ? 'alert' : 'status'" data-test="call-button-message">{{ message }}</span>
  </span>
</template>
