<script setup lang="ts">
// Настройки одного шаблона Word: название, вид, серия, правило номера и
// «активен».
//
// Было (аудит 16.10.2026): маршрут сохранения настроек на сервере был, а
// вызова из интерфейса — нет. Серию задать было негде, правило по умолчанию
// требовало серию, и автонумерация не работала ни у одного шаблона; выключить
// шаблон, не удаляя его, тоже было нельзя. Стало: форма под шаблоном; под
// правилом — каким будет следующий номер (его считает сервер по тем же
// правилам, что и при формировании, с учётом уже набранных номеров).
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { Button } from '@/components/ui/button';
import { templatesApi, type DocxTemplate } from './templates-api';

const props = defineProps<{ template: DocxTemplate }>();
const emit = defineEmits<{ saved: [template: DocxTemplate]; cancel: [] }>();

const PREVIEW_DELAY_MS = 350;
const SERIES_TAG = '{серия}';

const name = ref(props.template.name);
const kind = ref(props.template.contractKind ?? '');
const series = ref(props.template.settings.series);
const numberRule = ref(props.template.settings.numberRule);
const isActive = ref(props.template.isActive);
const example = ref<string | null>(null);
const ruleError = ref('');
const busy = ref(false);
const error = ref('');

const helpId = `number-rule-help-${props.template.id}`;
const errorText = (e: unknown): string => (e instanceof Error ? e.message : 'Не получилось. Повторите попытку.');
/** Серия задана, а в правиле её нет — в номер она не попадёт; говорим об этом прямо. */
const seriesUnused = computed(() => !!series.value.trim() && !numberRule.value.includes(SERIES_TAG));

let timer: ReturnType<typeof setTimeout> | null = null;
let requestNo = 0;
async function loadExample(): Promise<void> {
  const mine = ++requestNo;
  try {
    const { number } = await templatesApi.numberPreview(props.template.id,
      { series: series.value.trim(), numberRule: numberRule.value.trim() });
    if (mine !== requestNo) return;   // ответ на устаревший ввод
    example.value = number; ruleError.value = '';
  } catch (e) {
    if (mine !== requestNo) return;
    example.value = null; ruleError.value = errorText(e);
  }
}
watch([series, numberRule], () => {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => { void loadExample(); }, PREVIEW_DELAY_MS);
}, { immediate: true });
onBeforeUnmount(() => { if (timer) clearTimeout(timer); });

function addSeriesToRule(): void {
  numberRule.value = `${SERIES_TAG}-${numberRule.value}`;
}

async function save(): Promise<void> {
  if (!name.value.trim()) { error.value = 'Укажите название шаблона'; return; }
  busy.value = true; error.value = '';
  try {
    emit('saved', await templatesApi.updateSettings(props.template.id, {
      name: name.value.trim(), contractKind: kind.value.trim() || null, isActive: isActive.value,
      settings: { series: series.value.trim(), numberRule: numberRule.value.trim() },
    }));
  } catch (e) { error.value = errorText(e); } finally { busy.value = false; }
}
</script>

<template>
  <form class="mt-2 grid gap-2 border-t pt-2 sm:grid-cols-2" @submit.prevent="save">
    <label class="grid gap-1">Название<input v-model="name" class="h-9 rounded-md border bg-background px-2" maxlength="200" required></label>
    <label class="grid gap-1">Вид договора<input v-model="kind" class="h-9 rounded-md border bg-background px-2" maxlength="100" placeholder="Услуги, поставка…"></label>
    <label class="grid gap-1">Серия номера
      <input v-model="series" class="h-9 rounded-md border bg-background px-2" maxlength="10" placeholder="необязательно, например У">
    </label>
    <label class="grid gap-1">Правило номера
      <input v-model="numberRule" class="h-9 rounded-md border bg-background px-2 font-mono" maxlength="60"
        :aria-invalid="!!ruleError" :aria-describedby="helpId">
    </label>
    <div :id="helpId" class="text-xs text-muted-foreground sm:col-span-2">
      <p>Части правила: <code>{seq:3}</code> — порядковый номер из трёх цифр, <code>{yy}</code> или <code>{yyyy}</code> — год,
        <code>{серия}</code> — серия. Номер, уже стоящий в карточке, не меняется.</p>
      <p v-if="ruleError" class="text-destructive" role="alert">{{ ruleError }}</p>
      <p v-else-if="example" role="status">Следующий номер: <strong class="text-foreground">{{ example }}</strong></p>
      <p v-if="seriesUnused">Серии нет в правиле — в номер она не попадёт.
        <Button type="button" size="sm" variant="link" class="h-auto p-0" @click="addSeriesToRule">Добавить серию в правило</Button>
      </p>
    </div>
    <label class="flex items-center gap-2 sm:col-span-2">
      <input v-model="isActive" type="checkbox" class="size-4">
      Активен — предлагается при формировании договора
    </label>
    <p v-if="error" class="text-sm text-destructive sm:col-span-2" role="alert">{{ error }}</p>
    <div class="flex gap-2 sm:col-span-2">
      <Button type="submit" size="sm" :disabled="busy || !!ruleError">Сохранить</Button>
      <Button type="button" size="sm" variant="ghost" :disabled="busy" @click="emit('cancel')">Отмена</Button>
    </div>
  </form>
</template>
