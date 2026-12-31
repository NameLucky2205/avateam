<script setup lang="ts">
// Шапка карточки проекта (GitLab #372): что это за проект и для кого он.
// Значок, тип, ключ задач, «в составе», заказчик и описание — на одном экране
// с названием; раньше про проект было видно только название и счётчики задач.
import { computed, ref, watch } from 'vue';
import { api } from '../api';
import type { ProjectCode, ProjectCodeInput } from '../api/boards';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/sonner';
import { confirmAction } from '@/lib/action-help';
import CounterpartyPicker from '../records/CounterpartyPicker.vue';
import { recordPath } from '../records/record-link';
import { avatarColor, initials } from './board-avatars';
import { projectKindLabel, type ProjectNode } from './project-code';
import { t } from '@/i18n';

const props = defineProps<{
  projectId: number;
  name: string;
  /** Что о проекте объявлено явно; старый сервер поля не шлёт. */
  code?: ProjectCode | null;
  /** Проекты, которые видит человек: по ним находится название родителя. */
  projects?: ProjectNode[];
}>();
const emit = defineEmits<{ saved: [] }>();

const SUMMARY_MAX = 1000;
const CUSTOMER_MAX = 200;

const kind = computed(() => props.code?.kind ?? (props.code?.isProduct ? 'internal' : null));
const parentName = computed(() => {
  const id = props.code?.parentId;
  return id == null ? null : props.projects?.find((p) => p.projectId === id)?.name ?? null;
});
/** Продукт называем отдельно, только если он не сам проект и не прямой родитель: тех уже назвали. */
const productName = computed(() => {
  const product = props.code?.isProductRoot ? null : props.code?.product;
  return product && !(parentName.value && product.id === props.code?.parentId) ? product.title : null;
});
const summary = computed(() => (props.code?.summary ?? '').trim());
const customer = computed(() => (props.code?.customer ?? '').trim());
const customerRecord = computed(() => props.code?.customerRecord ?? null);
const hasCustomer = computed(() => Boolean(customerRecord.value || customer.value));

const editing = ref(false);
const opening = ref(false);
const saving = ref(false);
const draftSummary = ref('');
const draftCustomer = ref('');
const draftCustomerId = ref<number | null>(null);
const draftCustomerTitle = ref<string | null>(null);
const initialCustomerId = ref<number | null>(null);
const problem = computed(() => {
  if (draftSummary.value.trim().length > SUMMARY_MAX) return t('Описание не длиннее {v0} знаков', { v0: SUMMARY_MAX });
  if (draftCustomerId.value == null && draftCustomer.value.trim().length > CUSTOMER_MAX) return t('Заказчик не длиннее {v0} знаков', { v0: CUSTOMER_MAX });
  return '';
});

// Другой проект — правка предыдущего не должна остаться открытой.
watch(() => props.projectId, () => { editing.value = false; });

async function startEdit(): Promise<void> {
  if (opening.value) return;
  opening.value = true;
  try {
    // Право менять проект знает сервер: спрашиваем его, а не гадаем по роли.
    const settings = await api.boards.projectCode(props.projectId);
    if (!settings.canManage) {
      toast.error(t('Нет права менять этот проект'));
      return;
    }
    draftSummary.value = settings.summary ?? '';
    draftCustomer.value = settings.customer ?? '';
    draftCustomerId.value = settings.customerRecord?.id ?? null;
    initialCustomerId.value = draftCustomerId.value;
    draftCustomerTitle.value = settings.customerRecord?.title ?? null;
    editing.value = true;
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось открыть настройки проекта'));
  } finally {
    opening.value = false;
  }
}

// Логотип: сохраняется сразу при выборе файла, отдельно от описания.
const logoBroken = ref(false);
const logoBusy = ref(false);
const logoOverride = ref<string | null | undefined>(undefined);
const logoUrl = computed(() => {
  const url = logoOverride.value !== undefined ? logoOverride.value : props.code?.logoUrl ?? null;
  return url && !logoBroken.value ? url : null;
});
watch(() => [props.projectId, props.code?.logoUrl], () => { logoBroken.value = false; logoOverride.value = undefined; });

const LOGO_MAX_BYTES = 5 * 1024 * 1024;
async function onLogoPicked(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file || logoBusy.value) return;
  if (file.size > LOGO_MAX_BYTES) { toast.error(t('Логотип должен быть не больше 5 МБ')); return; }
  logoBusy.value = true;
  try {
    const saved = await api.boards.uploadProjectLogo(props.projectId, file);
    logoBroken.value = false;
    logoOverride.value = saved.logoUrl;
    toast.success(t('Логотип проекта сохранён'));
    emit('saved');
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось загрузить логотип'));
  } finally {
    logoBusy.value = false;
  }
}
async function removeLogo(): Promise<void> {
  if (logoBusy.value) return;
  const ok = await confirmAction(t('Убрать логотип проекта «{v0}»?', { v0: props.name }), {
    effect: t('Логотип проекта будет удалён, вместо него появится цветной значок с инициалами.'),
    scope: t('Только логотип этого проекта.'),
    undo: t('Логотип можно загрузить заново из файла.'),
  }, { confirmLabel: t('Убрать'), destructive: true });
  if (!ok) return;
  logoBusy.value = true;
  try {
    await api.boards.removeProjectLogo(props.projectId);
    logoOverride.value = null;
    toast.success(t('Логотип убран'));
    emit('saved');
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось убрать логотип'));
  } finally {
    logoBusy.value = false;
  }
}

async function save(): Promise<void> {
  if (saving.value || problem.value || !editing.value) return;
  saving.value = true;
  try {
    const customerChanged = draftCustomerId.value !== initialCustomerId.value;
    // Отправляем только поля шапки: соседние блоки и вкладки могут менять тип,
    // ключ задач, родителя и репозитории независимо (GitLab #756).
    const patch: Partial<ProjectCodeInput> = {
      summary: draftSummary.value.trim(),
      customer: draftCustomerId.value != null ? '' : draftCustomer.value.trim(),
      ...(customerChanged ? { customerId: draftCustomerId.value } : {}),
    };
    await api.boards.saveProjectCode(props.projectId, patch as ProjectCodeInput);
    editing.value = false;
    toast.success(t('Описание проекта сохранено'));
    emit('saved');
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось сохранить описание проекта'));
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <div class="flex items-start gap-3" data-test="project-header">
    <img
      v-if="logoUrl"
      :src="logoUrl" alt="" data-test="project-header-logo"
      class="size-10 shrink-0 rounded-xl border border-border/60 object-cover"
      @error="logoBroken = true"
    />
    <span
      v-else
      class="grid size-10 shrink-0 place-items-center rounded-xl text-sm font-bold text-white"
      :style="{ backgroundColor: avatarColor(name) }"
      aria-hidden="true"
      data-test="project-header-badge"
    >{{ initials(name) }}</span>
    <div class="min-w-0 flex-1 space-y-1">
      <div class="flex flex-wrap items-center gap-1.5 text-xs">
        <span
          v-if="kind" data-test="project-header-kind"
          class="rounded border px-1.5 py-px font-medium"
          :class="kind === 'internal'
            ? 'border-primary/40 bg-primary/10 text-primary'
            : 'border-status-warning-border bg-status-warning-bg text-status-warning-fg'"
        >{{ projectKindLabel(kind) }}</span>
        <span
          v-if="code?.isProductRoot" data-test="project-header-product"
          class="rounded border border-border/70 bg-muted/50 px-1.5 py-px font-medium"
          :title="t('Проект отмечен как сам продукт: он выпускает релизы')"
        >{{ t('продукт') }}</span>
        <span
          v-if="code?.taskKey" data-test="project-header-key"
          class="rounded border border-border/70 bg-muted/50 px-1.5 py-px font-mono text-muted-foreground"
          :title="t('Задачи проекта: {v0}-номер', { v0: code.taskKey })"
        >{{ code.taskKey }}</span>
        <span v-if="parentName" data-test="project-header-parent" class="text-muted-foreground">{{ t('в составе «') }}{{ parentName }}»</span>
        <span v-if="productName" data-test="project-header-in-product" class="text-muted-foreground">{{ t('продукт «') }}{{ productName }}»</span>
        <span v-if="customerRecord" data-test="project-header-customer" class="text-muted-foreground">{{ t('заказчик:') }} <a
          :href="recordPath(customerRecord.id)" target="_blank" rel="noopener noreferrer"
          data-test="project-header-customer-link" class="font-medium text-primary hover:underline"
        >{{ customerRecord.title }}</a></span>
        <span v-else-if="customer" data-test="project-header-customer" class="text-muted-foreground">{{ t('заказчик:') }} {{ customer }}</span>
        <Button
          v-if="!editing"
          type="button"
          variant="link"
          size="xs"
          data-test="project-header-edit"
          class="h-auto min-h-6 rounded px-1.5 py-0.5 text-xs font-normal text-muted-foreground underline-offset-2 hover:text-foreground"
          :disabled="opening"
          @click="startEdit"
        >{{ summary || hasCustomer ? t('Изменить') : t('Добавить описание') }}</Button>
      </div>

      <p v-if="!editing && summary" data-test="project-header-summary" class="whitespace-pre-line text-xs text-foreground/90">{{ summary }}</p>

      <form v-if="editing" data-test="project-header-form" class="space-y-2 pt-1" @submit.prevent="save">
        <textarea
          v-model="draftSummary"
          data-test="project-header-summary-input"
          rows="3"
          :maxlength="SUMMARY_MAX"
          :placeholder="t('Коротко: что это за проект и зачем он')"
          :aria-label="t('Описание проекта')"
          class="w-full rounded border border-border bg-background px-2 py-1.5 text-xs outline-none transition-colors focus:border-primary"
        ></textarea>
        <div class="space-y-1.5" data-test="project-header-customer-picker">
          <CounterpartyPicker v-model="draftCustomerId" :title="draftCustomerTitle" />
          <input
            v-if="draftCustomerId == null"
            v-model="draftCustomer"
            data-test="project-header-customer-input"
            :maxlength="CUSTOMER_MAX"
            :placeholder="t('Или заказчик текстом, если нет в справочнике')"
            :aria-label="t('Заказчик проекта')"
            class="h-7 w-full rounded border border-border bg-background px-2 text-xs outline-none transition-colors focus:border-primary"
          />
        </div>
        <div class="flex flex-wrap items-center gap-2 text-xs">
          <label class="inline-flex min-h-7 cursor-pointer items-center rounded border border-border px-2 py-1 transition-colors hover:bg-accent" :class="logoBusy ? 'pointer-events-none opacity-50' : ''">
            {{ logoUrl ? t('Заменить логотип') : t('Загрузить логотип') }}
            <input
              type="file" accept="image/jpeg,image/png,image/gif,image/webp" class="sr-only"
              data-test="project-header-logo-input" :disabled="logoBusy" @change="onLogoPicked"
            />
          </label>
          <Button
            v-if="logoUrl"
            type="button"
            variant="ghost"
            size="xs"
            data-test="project-header-logo-remove"
            class="h-7 rounded px-2 py-1 text-xs font-normal text-muted-foreground hover:text-destructive"
            :disabled="logoBusy"
            @click="removeLogo"
          >{{ t('Убрать логотип') }}</Button>
          <span class="text-xs text-muted-foreground">{{ t('JPEG, PNG, GIF или WebP до 5 МБ — обрежется до квадрата.') }}</span>
        </div>
        <p v-if="problem" class="text-xs text-destructive">{{ problem }}</p>
        <div class="flex items-center gap-2">
          <Button
            type="submit"
            variant="default"
            size="xs"
            data-test="project-header-save"
            class="h-7 rounded px-2.5 py-1 text-xs"
            :disabled="saving || !!problem"
          >{{ t('Сохранить') }}</Button>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            data-test="project-header-cancel"
            class="h-7 rounded px-2 py-1 text-xs font-normal text-muted-foreground hover:text-foreground"
            :disabled="saving"
            @click="editing = false"
          >{{ t('Отмена') }}</Button>
          <span class="text-xs text-muted-foreground">{{ t('Тип, ключ задач и «входит в» — в настройках проекта.') }}</span>
        </div>
      </form>
    </div>
  </div>
</template>
