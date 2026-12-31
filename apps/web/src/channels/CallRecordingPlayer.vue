<script setup lang="ts">
/**
 * Запись разговора в строке звонка (GitLab #289).
 *
 * Файл лежит в закрытом хранилище и отдаётся только с токеном сотрудника,
 * поэтому в <audio> попадает не адрес, а загруженный blob. Загрузка — по
 * нажатию: лента из двадцати звонков не должна тянуть двадцать файлов.
 */
import { onBeforeUnmount, ref, watch } from 'vue';
import { Button } from '@/components/ui/button';
import { api } from '../api';
import { recordingLabel, type CallRecordingState } from './call-tools';
import { t } from '@/i18n';

const props = defineProps<{ actionId: number; state?: CallRecordingState | null }>();
const src = ref('');
const loading = ref(false);
const error = ref('');
let seq = 0;
/** Повтор запрошен: запись снова ждёт АТС, до обновления карточки показываем это здесь. */
const retried = ref(false);
const retrying = ref(false);
const retryError = ref('');

function release(): void { if (src.value) { URL.revokeObjectURL(src.value); src.value = ''; } }
watch(() => props.actionId, () => { seq += 1; release(); error.value = ''; loading.value = false; retried.value = false; retrying.value = false; retryError.value = ''; });
onBeforeUnmount(() => { seq += 1; release(); });

async function load(): Promise<void> {
  if (loading.value) return;
  const mine = ++seq; loading.value = true; error.value = '';
  try {
    const blob = await api.callRecording(props.actionId);
    if (mine === seq) src.value = URL.createObjectURL(blob);
  } catch (e) {
    if (mine === seq) error.value = e instanceof Error ? e.message : t('Не удалось загрузить запись');
  } finally {
    if (mine === seq) loading.value = false;
  }
}

/**
 * «Не удалось получить» — не навсегда: запись в АТС могла появиться позже.
 * Повтор обнуляет счётчик попыток и возвращает запись в очередь скачивания.
 */
async function retry(): Promise<void> {
  if (retrying.value) return;
  const action = props.actionId;
  retrying.value = true; retryError.value = '';
  try {
    await api.retryCallRecording(action);
    if (action === props.actionId) retried.value = true;
  } catch (e) {
    if (action === props.actionId) retryError.value = e instanceof Error ? e.message : t('Не удалось запросить запись повторно');
  } finally {
    if (action === props.actionId) retrying.value = false;
  }
}
</script>

<template>
  <div class="text-xs" data-test="call-recording" @click.stop>
    <template v-if="state === 'stored'">
      <!-- Субтитров у записи разговора нет: это телефонный звонок, а не подготовленное видео. -->
      <audio v-if="src" :src="src" controls autoplay preload="auto" class="h-9 w-full max-w-md" :aria-label="t('Запись разговора')" data-test="call-recording-audio"></audio>
      <Button v-else type="button" variant="outline" size="xs" class="h-auto px-2 py-1 text-primary shadow-none" :disabled="loading" data-test="call-recording-play" @click="load">
        {{ loading ? t('Загружаем запись…') : t('Прослушать запись') }}
      </Button>
      <p v-if="error" class="mt-1 text-destructive" role="alert">{{ error }} <Button type="button" variant="link" size="xs" class="h-auto p-0 text-destructive underline hover:text-destructive" @click="load">{{ t('Повторить') }}</Button></p>
    </template>
    <span v-else-if="retried" class="text-muted-foreground" role="status" data-test="call-recording-retried">{{ t('Запись запрошена у АТС повторно. Обновите карточку через минуту.') }}</span>
    <span v-else-if="state === 'expired'" class="text-muted-foreground" data-test="call-recording-state">{{ recordingLabel(state) }}</span>
    <template v-else-if="state === 'failed'">
      <span class="text-muted-foreground" data-test="call-recording-state">{{ recordingLabel(state) }}</span>
      <Button type="button" variant="outline" size="xs" class="ml-2 h-auto px-2 py-1 text-primary shadow-none" :disabled="retrying" data-test="call-recording-retry" @click="retry">
        {{ retrying ? t('Запрашиваем…') : t('Попробовать ещё раз') }}
      </Button>
      <p v-if="retryError" class="mt-1 text-destructive" role="alert">{{ retryError }}</p>
    </template>
    <span v-else class="text-muted-foreground" data-test="call-recording-state">{{ recordingLabel(state) }}</span>
  </div>
</template>
