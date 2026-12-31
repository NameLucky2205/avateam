<script setup lang="ts">
// Настройки → «Шаблоны документов» → «Договоры Word»: загрузка .docx, новая версия,
// версии, скачивание, настройки шаблона (название, вид, серия и правило
// номера, «активен» — TemplateSettingsForm), панель «Поля» с примерами и блок
// «Наша сторона». Менять — владелец и администратор (canManage), читать — все
// сотрудники. Ошибки разбора шаблона приходят с сервера человеческими
// («Неизвестное поле {{party.innn}} — возможно, {{party.inn}}») и
// показываются как есть.
import OwnPartyPicker from './OwnPartyPicker.vue';
import TemplateSettingsForm from './TemplateSettingsForm.vue';
import { computed, onMounted, ref, watch } from 'vue';
import { Download, Upload } from '@/components/icons';
import type { TemplateFieldDef, TemplateFieldGroup, TemplateFieldGroupDef } from '@avateam/shared';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { authHeader } from '../../auth';
import { TEMPLATE_MAX_BYTES, templatesApi, type DocumentDefaults, type DocxTemplate, type TemplateVersion } from './templates-api';
import { api } from '@/api';
import { recordPath } from '../../records/record-link';
import { appliesLabel, ownPartyRequisites, type RequisiteState } from './view';
import { t as tr } from '@/i18n';

const props = defineProps<{ canManage: boolean; objectTypes: Array<{ key: string; name: string }> }>();

const templates = ref<DocxTemplate[]>([]);
const fields = ref<TemplateFieldDef[]>([]);
const groups = ref<Partial<Record<TemplateFieldGroup, TemplateFieldGroupDef>>>({});
const defaults = ref<DocumentDefaults>({ ownPartyId: null, vatRate: undefined, city: '' });
const defaultsLoaded = ref(false);
const loadFailed = ref(false);
const versions = ref<Record<number, TemplateVersion[]>>({});
const name = ref('');
const type = ref('contract');
const saveAsDraft = ref(false);
const busy = ref(false);
const error = ref('');
const notice = ref('');
const warning = ref('');
const upload = ref<HTMLInputElement | null>(null);
const versionTarget = ref<number | null>(null);
const versionInput = ref<HTMLInputElement | null>(null);
const editing = ref<number | null>(null);

/** Тег поля для показа: в шаблоне Vue двойные скобки внутри {{ }} не написать. */
const tag = (key: string): string => `{{${key}}}`;
const errorText = (e: unknown): string => (e instanceof Error ? e.message : tr('Не получилось. Повторите попытку.'));
const ANY_TYPE = '__any__';
const UNSET_VAT = '__unset__';
const ZERO_TAGS_WARNING = tr('В загруженном .docx не найдено ни одного поля в двойных фигурных скобках {{…}} ')
  + tr('(например, {{party.inn}}). Если использовались одинарные скобки {inn}, замените их на двойные — ')
  + tr('иначе реквизиты не подставятся.');
const typeChoice = computed<string>({
  get: () => type.value || ANY_TYPE,
  set: (v) => { type.value = v === ANY_TYPE ? '' : v; },
});
const vatChoice = computed<string>({
  get: () => (defaults.value.vatRate === undefined ? UNSET_VAT : defaults.value.vatRate === null ? 'none' : String(defaults.value.vatRate)),
  set: (v: string) => { defaults.value = { ...defaults.value, vatRate: v === UNSET_VAT ? undefined : v === 'none' ? null : Number(v) }; },
});
const byGroup = computed(() => Object.entries(groups.value).map(([key, def]) => ({
  key, label: def?.label ? tr(def.label) : key, items: fields.value.filter((f) => f.group === key),
})));

const defaultsDisabled = computed(() => !props.canManage || !defaultsLoaded.value || busy.value);

async function run(action: () => Promise<void>, done = ''): Promise<void> {
  busy.value = true; error.value = ''; notice.value = ''; warning.value = '';
  try { await action(); notice.value = done; } catch (e) { error.value = errorText(e); } finally { busy.value = false; }
}

async function loadInitial(): Promise<void> {
  loadFailed.value = false;
  await run(async () => {
    try {
      const [list, catalog, saved] = await Promise.all([templatesApi.list(), templatesApi.fields(), templatesApi.defaults()]);
      templates.value = list; fields.value = catalog.fields; groups.value = catalog.groups; defaults.value = saved;
      defaultsLoaded.value = true;
    } catch (e) {
      loadFailed.value = true;
      throw e;
    }
  });
}

onMounted(() => { void loadInitial(); });

function picked(input: HTMLInputElement | null): File | null {
  const file = input?.files?.[0] ?? null;
  if (input) input.value = '';
  if (file && file.size > TEMPLATE_MAX_BYTES) {
    error.value = tr('Файл «{v0}» больше {v1} МБ. ', { v0: file.name, v1: TEMPLATE_MAX_BYTES / 1024 / 1024 })
      + tr('Уменьшите или удалите крупные картинки в документе, сохраните его заново и загрузите.');
    notice.value = '';
    return null;
  }
  return file;
}

async function create(): Promise<void> {
  const file = picked(upload.value);
  if (!file) return;
  const draft = saveAsDraft.value;
  await run(async () => {
    const created = await templatesApi.create(file, { name: name.value.trim() || file.name.replace(/\.docx$/i, ''),
      type: type.value || null, isActive: !draft });
    templates.value = [...templates.value, created]; name.value = '';
    if (created.current && created.current.fields.length === 0) warning.value = ZERO_TAGS_WARNING;
  }, draft ? tr('Черновик сохранён. Он не используется в формировании до включения в настройках шаблона.') : tr('Шаблон загружен.'));
}

async function addVersion(): Promise<void> {
  const file = picked(versionInput.value);
  const id = versionTarget.value;
  if (!file || !id) return;
  await run(async () => {
    const updated = await templatesApi.addVersion(id, file);
    templates.value = templates.value.map((t) => (t.id === id ? updated : t));
    if (updated.current && updated.current.fields.length === 0) warning.value = ZERO_TAGS_WARNING;
  }, tr('Новая версия загружена. Прежние договоры остаются со своей версией.'));
}

function settingsSaved(updated: DocxTemplate): void {
  templates.value = templates.value.map((t) => (t.id === updated.id ? updated : t));
  editing.value = null;
  notice.value = tr('Настройки шаблона сохранены.'); error.value = '';
}

/**
 * Строка под названием: для каких записей, вид, правило номера и серия — чтобы
 * видеть их без формы. «Для каких» — договорный шаблон предлагается и сделкам
 * (жучок №202), и это должно быть видно здесь, а не угадываться.
 */
function summary(t: DocxTemplate): string {
  const parts = [appliesLabel(t.objectTypeKey, props.objectTypes), t.contractKind ? tr(t.contractKind) : '', tr('номер по правилу {v0}', { v0: t.settings.numberRule }),
    t.settings.series ? tr('серия {v0}', { v0: t.settings.series }) : ''];
  return parts.filter(Boolean).join(' · ');
}

async function toggleVersions(id: number): Promise<void> {
  if (versions.value[id]) { const { [id]: _, ...rest } = versions.value; versions.value = rest; return; }
  await run(async () => { versions.value = { ...versions.value, [id]: await templatesApi.versions(id) }; });
}

async function saveFile(path: string, filename: string): Promise<void> {
  await run(async () => {
    const response = await fetch(path, { headers: authHeader() });
    if (!response.ok) throw new Error(tr('Не удалось скачать файл. Повторите попытку.'));
    const url = URL.createObjectURL(await response.blob());
    const link = Object.assign(document.createElement('a'), { href: url, download: filename });
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
}
const download = (templateId: number, v: TemplateVersion): Promise<void> => saveFile(templatesApi.versionFileUrl(templateId, v.id), v.filename);
/** Образец договора с готовыми полями: поправить в Word и загрузить как шаблон. */
const downloadSample = (): Promise<void> => saveFile('/api/document-templates/sample', tr('Образец шаблона договора.docx'));

const saveDefaults = () => {
  if (!defaultsLoaded.value || busy.value) return Promise.resolve();
  return run(async () => { defaults.value = await templatesApi.saveDefaults(defaults.value); }, tr('Сохранено.'));
};

/*
 * Реквизиты выбранной карточки нашей организации — прямо здесь (GitLab #122).
 * Было: в «Нашей стороне» только выбор карточки, и что в ней пусто, узнавали
 * лишь при формировании договора — по подсказке, которая вела обратно сюда.
 */
const ownRequisites = ref<RequisiteState[] | null>(null);
const ownCardError = ref('');
let ownCardNo = 0;
watch(() => defaults.value.ownPartyId, async (id) => {
  const mine = ++ownCardNo;
  ownRequisites.value = null; ownCardError.value = '';
  if (!id) return;
  try {
    const card = await api.record(id);
    if (mine === ownCardNo) ownRequisites.value = ownPartyRequisites({ title: card.title ?? null, data: card.data ?? null });
  } catch (e) {
    if (mine === ownCardNo) ownCardError.value = tr('Карточку #{v0} открыть не удалось: {v1}', { v0: id, v1: errorText(e) });
  }
});
const ownMissing = computed(() => (ownRequisites.value ?? []).filter((r) => !r.filled).map((r) => tr(r.label)));
</script>

<template>
  <section class="space-y-4">
    <div v-if="error" class="flex flex-wrap items-center gap-2 text-sm text-destructive" role="alert">
      <span>{{ error }}</span>
      <Button v-if="loadFailed" type="button" variant="outline" size="xs" :disabled="busy" @click="loadInitial">{{ tr('Повторить') }}</Button>
    </div>
    <p v-if="notice" class="text-sm" role="status">{{ notice }}</p>
    <p v-if="warning" class="rounded-md border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-3 py-2 text-sm text-[var(--tone-warning-fg)]" role="status" data-test="zero-tags-warning">{{ warning }}</p>
    <div v-if="props.canManage" class="flex flex-wrap items-end gap-2 rounded-md border p-3">
      <label class="grid gap-1 text-sm">{{ tr('Название') }}<input v-model="name" class="h-9 rounded-lg border border-control bg-surface-card px-2.5" :placeholder="tr('Договор услуг')"></label>
      <div class="grid min-w-44 gap-1 text-sm">
        <span>{{ tr('Для записей') }}</span>
        <Select v-model="typeChoice">
          <SelectTrigger class="w-full min-w-0" :aria-label="tr('Для записей')">
            <SelectValue class="truncate" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem :value="ANY_TYPE">{{ tr('любого типа') }}</SelectItem>
            <SelectItem v-for="t in objectTypes" :key="t.key" :value="t.key">{{ t.name }}</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <label class="inline-flex min-h-9 cursor-pointer items-center gap-2 text-sm">
        <Checkbox
          :model-value="saveAsDraft"
          :disabled="busy"
          :aria-label="tr('Сохранить черновиком')"
          aria-describedby="template-draft-help"
          @update:model-value="saveAsDraft = $event === true"
        />
        <span>{{ tr('Сохранить черновиком') }}</span>
      </label>
      <Button :disabled="busy" @click="upload?.click()"><Upload class="size-4" />{{ tr('Загрузить .docx') }}</Button>
      <Button variant="outline" :disabled="busy" :title="tr('Договор услуг, где на местах реквизитов, сумм и дат уже стоят поля')" @click="downloadSample">
        <Download class="size-4" />{{ tr('Скачать образец') }} </Button>
      <input ref="upload" type="file" class="hidden" accept=".docx" :aria-label="tr('Шаблон Word')" @change="create">
      <input ref="versionInput" type="file" class="hidden" accept=".docx" :aria-label="tr('Новая версия шаблона')" @change="addVersion">
      <p id="template-draft-help" class="basis-full text-xs text-muted-foreground">{{ tr('Черновик можно просмотреть в списке и скачать. Он не используется в формировании до включения в настройках шаблона.') }}</p>
      <p class="basis-full text-xs text-muted-foreground">{{ tr('Шаблон для договоров предлагается и в сделках: договор по сделке формируется из её карточки.') }}</p>
      <!-- Справка к образцу живёт здесь, а не в самом .docx: раздел «Как пользоваться
           образцом» попадал в сформированный договор (GitLab #124). -->
      <details class="basis-full text-xs text-muted-foreground">
        <summary class="inline-flex min-h-6 cursor-pointer items-center">{{ tr('Как пользоваться образцом') }}</summary>
        <p class="mt-1">{{ tr('Поля в двойных фигурных скобках ERP заполнит сама из карточки договора или сделки и реквизитов сторон. Знак «?» в конце поля — необязательное: если значения нет, место останется пустым, а договор всё равно сформируется. Без «?» пустое поле остановит формирование и покажет, что и где заполнить.') }}</p>
        <p class="mt-1">{{ tr('Реквизиты сторон в образце стоят одним полем «Реквизиты одной строкой»: пустые реквизиты в него не попадают. Меняйте текст и оформление как угодно, только не разрывайте сами поля.') }}</p>
      </details>
    </div>
    <p v-if="!busy && !error && !templates.length" class="rounded-md border border-dashed p-3 text-sm text-muted-foreground"> {{ tr('Шаблонов договоров пока нет — договор не из чего сформировать ни в договоре, ни в сделке.') }} {{ props.canManage ? tr('Скачайте образец, впишите в него текст вашего договора в Word и загрузите.') : tr('Загрузить шаблон может владелец или администратор.') }}
    </p>
    <article v-for="t in templates" :key="t.id" class="rounded-md border p-3 text-sm">
      <div class="flex flex-wrap items-center gap-2">
        <strong class="mr-auto">{{ t.name }}
          <span v-if="!t.isActive" class="ml-1 rounded bg-muted px-1.5 text-xs font-normal">{{ tr('выключен — не предлагается') }}</span>
        </strong>
        <span :class="t.current && t.current.fields.length === 0 ? 'text-[var(--tone-warning-fg)]' : 'text-muted-foreground'">
          v{{ t.current?.version ?? '—' }} {{ tr('· полей:') }} {{ t.current?.fields.length ?? 0 }}<template v-if="t.current && t.current.fields.length === 0"> {{ tr('(теги \u007b\u007b…\u007d\u007d не найдены)') }}</template>
        </span>
        <Button v-if="props.canManage" size="sm" variant="ghost" :disabled="busy" :aria-expanded="editing === t.id"
          @click="editing = editing === t.id ? null : t.id">{{ tr('Настройки') }}</Button>
        <Button v-if="props.canManage" size="sm" variant="ghost" :disabled="busy" @click="versionTarget = t.id; versionInput?.click()">{{ tr('Новая версия') }}</Button>
        <Button size="sm" variant="ghost" :aria-expanded="!!versions[t.id]" @click="toggleVersions(t.id)">{{ tr('Версии') }}</Button>
      </div>
      <p class="text-xs text-muted-foreground">{{ summary(t) }}</p>
      <TemplateSettingsForm v-if="editing === t.id" :template="t" @saved="settingsSaved" @cancel="editing = null" />
      <ul v-if="versions[t.id]" class="mt-2 space-y-1 border-t pt-2">
        <li v-for="v in versions[t.id]" :key="v.id" class="flex items-center gap-2">
          <span class="mr-auto">v{{ v.version }} · {{ v.filename }}</span>
          <Button v-if="props.canManage || v.source !== 'attachment'" size="sm" variant="ghost" @click="download(t.id, v)"><Download class="size-4" />{{ tr('Скачать') }}</Button>
          <span v-else class="text-xs text-muted-foreground" :title="tr('Сделана из вложения записи: исходный файл скачивает администратор')">{{ tr('из вложения записи') }}</span>
        </li>
      </ul>
    </article>
    <details class="rounded-md border p-3 text-sm">
      <summary class="inline-flex min-h-6 cursor-pointer items-center font-medium">{{ tr('Поля для шаблона') }}</summary>
      <p class="my-2 text-muted-foreground">{{ tr('Вставьте в документ Word поле в двойных фигурных скобках, например') }} <code v-text="tag('party.inn')" />{{ tr('. Знак ? в конце — поле необязательное:') }} <code v-text="tag('party.kpp?')" />.</p>
      <div v-for="g in byGroup" :key="g.key" class="mt-2">
        <h3 class="font-medium">{{ g.label }}</h3>
        <table class="w-full">
          <tbody>
            <tr v-for="f in g.items" :key="f.key">
              <td class="py-0.5 pr-2 font-mono text-xs" v-text="tag(f.key)" /><td class="pr-2">{{ tr(f.short) }}</td>
              <td class="text-muted-foreground">{{ tr(f.example) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </details>
    <div class="grid items-start gap-3 rounded-md border p-3 text-sm sm:grid-cols-3">
      <h3 class="font-medium sm:col-span-3">{{ tr('Наша сторона') }}</h3>
      <p v-if="loadFailed && !defaultsLoaded" class="text-xs text-muted-foreground sm:col-span-3">{{ tr('Настройки не загружены. Повторите загрузку, чтобы изменить их.') }}</p>
      <div class="grid min-w-0 gap-1">{{ tr('Наша организация (реквизиты в договоре)') }} <OwnPartyPicker v-model="defaults.ownPartyId" :disabled="defaultsDisabled" />
        <p v-if="ownCardError" class="text-xs text-destructive" role="alert">{{ ownCardError }}</p>
        <p v-else-if="ownRequisites && ownMissing.length" class="text-xs text-destructive"> {{ tr('В карточке не заполнено:') }} {{ ownMissing.join(', ') }}{{ tr('. Реквизиты берутся из карточки, а не из этих настроек.') }} </p>
        <p v-else-if="ownRequisites" class="text-xs text-[var(--tone-success-fg)]">{{ tr('Реквизиты в карточке заполнены.') }}</p>
        <a v-if="defaults.ownPartyId" :href="recordPath(defaults.ownPartyId)" target="_blank" rel="noopener"
          class="inline-flex min-h-6 items-center text-xs text-primary hover:underline">{{ tr('Открыть карточку нашей организации') }}</a>
      </div>
      <div class="grid min-w-0 gap-1">
        <span>{{ tr('НДС') }}</span>
        <Select v-model="vatChoice" :disabled="defaultsDisabled">
          <SelectTrigger class="w-full min-w-0" :aria-label="tr('НДС')">
            <SelectValue class="truncate" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem :value="UNSET_VAT">{{ tr('не выбрано') }}</SelectItem>
            <SelectItem value="22">22 %</SelectItem>
            <SelectItem value="20">20 %</SelectItem>
            <SelectItem value="10">10 %</SelectItem>
            <SelectItem value="7">{{ tr('7 % (УСН)') }}</SelectItem>
            <SelectItem value="5">{{ tr('5 % (УСН)') }}</SelectItem>
            <SelectItem value="0">0 %</SelectItem>
            <SelectItem value="none">{{ tr('без НДС') }}</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <label class="grid min-w-0 gap-1">{{ tr('Город заключения') }}<input v-model="defaults.city" class="h-9 rounded-lg border border-control bg-surface-card px-2.5" :disabled="defaultsDisabled"></label>
      <div v-if="props.canManage" class="sm:col-span-3"><Button size="sm" :disabled="busy || !defaultsLoaded" @click="saveDefaults">{{ tr('Сохранить') }}</Button></div>
    </div>
  </section>
</template>
