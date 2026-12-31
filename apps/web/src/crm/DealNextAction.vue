<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { api } from '../api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { t } from '@/i18n';
const props = defineProps<{ recordId: number; data: Record<string, unknown>; mayEdit: boolean; statusSince?: string | null; active?: boolean; visibleFieldKeys?: readonly string[]; readOnlyFieldKeys?: readonly string[] }>();
const emit = defineEmits<{ changed: [] }>();
const visible = (key: string) => props.visibleFieldKeys?.includes(key) ?? false;
const editable = (key: string) => props.mayEdit && visible(key) && !props.readOnlyFieldKeys?.includes(key);
const action = ref(''); const reason = ref(''); const busy = ref(false); const error = ref('');
let saveSeq = 0;
watch(() => props.recordId, () => { saveSeq++; busy.value = false; error.value = ''; });
watch(() => [props.recordId, props.data] as const, () => { action.value = typeof props.data.next_action === 'string' ? props.data.next_action : ''; reason.value = typeof props.data.loss_reason === 'string' ? props.data.loss_reason : ''; }, { immediate: true });
const stagnantDays = computed(() => props.statusSince ? Math.max(0, Math.floor((Date.now() - Date.parse(props.statusSince)) / 86400000)) : 0);
const stale = computed(() => { const threshold = Number(props.data.stagnation_days ?? 14); return props.active !== false && threshold > 0 && stagnantDays.value >= threshold; });
const changes = computed<Record<string, string>>(() => {
  const patch: Record<string, string> = {};
  for (const [key, draft] of [['next_action', action.value], ['loss_reason', reason.value]] as const) {
    const before = typeof props.data[key] === 'string' ? props.data[key].trim() : '';
    if (editable(key) && draft.trim() !== before) patch[key] = draft.trim();
  }
  return patch;
});
const hasChanges = computed(() => Object.keys(changes.value).length > 0);
async function save() {
  if (busy.value || !hasChanges.value) return;
  const targetId = props.recordId;
  const seq = ++saveSeq;
  const data = { ...changes.value };
  busy.value = true; error.value = '';
  try {
    await api.updateRecord(targetId, { data });
    if (seq === saveSeq && targetId === props.recordId) emit('changed');
  }
  catch (e) {
    if (seq === saveSeq && targetId === props.recordId) {
      error.value = e instanceof Error ? e.message : t('Не удалось сохранить действие');
    }
  }
  finally { if (seq === saveSeq) busy.value = false; }
}

</script>
<template>
  <section v-if="visible('next_action') || visible('loss_reason')" class="space-y-2 rounded-lg border border-border p-3">
    <h3 class="text-sm font-medium">{{ t('Следующее действие по сделке') }}</h3>
    <p v-if="stale" role="status" class="text-xs text-status-warning-fg">{{ t('Застой на этапе:') }} {{ stagnantDays }} {{ t('дн. Проверьте актуальность следующего действия.') }}</p>
    <label v-if="visible('next_action')" class="block text-xs">{{ t('Следующее действие') }}<Input v-model="action" :disabled="!editable('next_action') || busy" :placeholder="t('Что и с кем сделать дальше')" maxlength="2000" /></label>
    <label v-if="visible('loss_reason')" class="block text-xs">{{ t('Причина проигрыша') }}<Input v-model="reason" :disabled="!editable('loss_reason') || busy" :placeholder="t('Обязательна перед переходом в проигранную стадию')" maxlength="2000" /></label>
    <p v-if="error" role="alert" class="text-xs text-destructive">{{ error }}</p>
    <Button v-if="mayEdit" size="sm" :disabled="busy || !hasChanges" @click="save">{{ t('Сохранить') }}</Button>
  </section>
</template>
