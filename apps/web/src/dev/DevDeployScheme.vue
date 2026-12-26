<script setup lang="ts">
// Схема выкладки проекта (GitLab #383) на вкладке «Код»: через какие этапы идёт
// код, из какой ветки и в какое окружение GitLab, и что считать «На проверке».
// Своя форма и своё сохранение: настройки кода выше от неё не зависят.
// Без своей схемы проект берёт схему продукта: её этапы видны, но не правятся (GitLab #386).
import { computed, ref } from 'vue';
import { X } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { toast } from '@/components/ui/sonner';
import { api } from '../api';
import type { DeployScheme, DeploySchemeSettings, DeployStage } from '../api/boards';
import DevSelect from './DevSelect.vue';
import {
  MAX_STAGES, ONLY_VISIBLE, STAGE_KIND_OPTIONS, addStage, cloneScheme, copyScheme, mismatchText, ownTargets, projectNames, reviewOptions,
  sameScheme, schemeProblem, templateScheme, unseenEnvironments,
} from './deploy-scheme';
import { t as tr } from '@/i18n';

const props = defineProps<{ projectId: number }>();

const data = ref<DeploySchemeSettings | null>(null);
/** null — схемы нет и её не начали заполнять. */
const form = ref<DeployScheme | null>(null);
const saving = ref(false);

function accept(next: DeploySchemeSettings): void {
  data.value = next;
  form.value = next.scheme && !next.productScheme ? cloneScheme(next.scheme) : null;
}
void (async () => {
  // Схема — дополнение к вкладке: старый сервер её не знает, остальное видно как раньше.
  try { accept(await api.boards.deployScheme(props.projectId)); } catch { data.value = null; }
})();

const canManage = computed(() => !!data.value?.canManage);
const dirty = computed(() => !!form.value && !(!data.value?.productScheme && data.value?.scheme && sameScheme(form.value, data.value.scheme)));
const problem = computed(() => (form.value ? schemeProblem(form.value) : null));
const unseen = computed(() => (form.value?.enabled && data.value ? unseenEnvironments(form.value, data.value.seen) : []));
const reviews = computed(() => reviewOptions(form.value?.stages ?? []));
/** Выбор репозитория нужен, только когда их несколько — или когда он уже задан. */
const manyRepos = computed(() =>
  (data.value?.repos.length ?? 0) > 1 || !!form.value?.stages.some((s) => s.targets.some((t) => t.repoId !== null)));
const branches = computed(() => [...new Set([
  ...(data.value?.repos ?? []).flatMap((r) => r.defaultBranch ?? []), ...(data.value?.seen ?? []).map((s) => s.branch),
])]);
const environments = computed(() => [...new Set((data.value?.seen ?? []).map((s) => s.environment))]);

function start(kind: 'test-prod' | 'prod'): void {
  if (data.value) form.value = templateScheme(kind, data.value);
}
function move(index: number, by: number): void {
  const stages = form.value!.stages;
  stages.splice(index + by, 0, ...stages.splice(index, 1));
}
function addTarget(stage: DeployStage): void {
  const free = data.value!.repos.find((r) => !stage.targets.some((t) => t.repoId === r.id));
  if (free) stage.targets.push({ repoId: free.id, branch: '', environment: '' });
}
/** Своя вместо схемы продукта: отложенная раньше — как была, иначе копия для правки. */
function startOwn(): void {
  const d = data.value;
  if (!d?.productScheme) return;
  form.value = d.scheme?.stages.length ? { ...cloneScheme(d.scheme), enabled: true } : copyScheme(d.productScheme, d.repos);
}
const mismatch = computed(() => (data.value ? mismatchText(data.value) : null));
const productReview = computed(() => {
  const s = data.value?.productScheme;
  return s ? reviewOptions(s.stages).find((o) => o.value === s.reviewOn)?.label ?? '' : '';
});
const repoName = (id: number): string => data.value!.repos.find((r) => r.id === id)?.name ?? `№ ${id}`;

async function takeFromProduct(): Promise<void> {
  if (saving.value) return;
  saving.value = true;
  try {
    accept(await api.boards.takeProductScheme(props.projectId));
    toast.success(tr('Проект берёт схему продукта'));
  } catch (e) {
    toast.error(e instanceof Error && e.message ? e.message : tr('Не удалось взять схему продукта'));
  } finally {
    saving.value = false;
  }
}
const repoGone = (id: number | null): boolean => id !== null && !data.value!.repos.some((r) => r.id === id);
function repoOptionsFor(repoId: number | null): Array<{ value: number | null; label: string }> {
  return [
    { value: null, label: tr('Все репозитории проекта') },
    ...(repoGone(repoId) && repoId !== null
      ? [{ value: repoId, label: tr('Репозиторий № {v0} (не отмечен у проекта)', { v0: repoId }) }]
      : []),
    ...(data.value?.repos ?? []).map((r) => ({ value: r.id, label: r.name })),
  ];
}

async function save(): Promise<void> {
  if (!form.value || !canManage.value || problem.value || saving.value) return;
  saving.value = true;
  try {
    accept(await api.boards.saveDeployScheme(props.projectId, data.value?.productScheme ? { ...form.value, useProduct: false } : form.value));
    toast.success(tr('Схема выкладки сохранена'));
  } catch (e) {
    toast.error(e instanceof Error && e.message ? e.message : tr('Не удалось сохранить схему выкладки'));
  } finally {
    saving.value = false;
  }
}

const field = 'h-7 min-w-0 rounded border border-border bg-background px-2 text-xs outline-none transition-colors focus:border-primary';
</script>

<template>
  <form
    v-if="data" data-test="deploy-scheme"
    class="space-y-2 rounded-md border border-border bg-muted/25 p-2.5 text-xs"
    @submit.prevent="save"
  >
    <div class="flex flex-wrap items-center gap-2">
      <h3 class="flex-1 font-medium">{{ tr('Схема выкладки') }}</h3>
      <label v-if="form" class="flex cursor-pointer items-center gap-1.5">
        <Checkbox
          :model-value="form.enabled"
          :disabled="!canManage"
          data-test="deploy-scheme-enabled"
          @update:model-value="form.enabled = $event === true"
        /> {{ tr('Вести задачи по схеме') }} </label>
    </div>

    <template v-if="!form && data.productScheme && data.product">
      <p data-test="deploy-scheme-product">{{ tr('Схема взята у продукта «') }}{{ data.product.title }}».</p>
      <ol class="space-y-1" :aria-label="tr('Этапы схемы продукта')">
        <li v-for="(stage, i) in data.productScheme.stages" :key="stage.id ?? i" data-test="product-stage" class="rounded-md border border-border bg-background/60 px-2 py-1.5">
          <span class="font-medium">{{ i + 1 }}. {{ stage.name }}</span>
          <span v-for="(t, j) in ownTargets(stage, data.repos)" :key="j" class="block break-all text-muted-foreground">
            <template v-if="t.repoId !== null">{{ repoName(t.repoId) }}: </template><code>{{ t.branch }}</code> → <code>{{ t.environment }}</code>
          </span>
        </li>
      </ol>
      <p class="text-muted-foreground" data-test="product-review">{{ tr('Задача «На проверке», когда') }} {{ productReview }}.</p>
      <div v-if="canManage" class="flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="xs" data-test="deploy-scheme-own" @click="startOwn">{{ data.scheme?.stages.length ? tr('Вернуть свою') : tr('Завести свою') }}</Button>
      </div>
    </template>

    <template v-else-if="!form">
      <!-- Один текст для всех: действует ли схема закрытого продукта, отсюда не видно, и утверждать «общие правила» нельзя. -->
      <p class="text-muted-foreground" data-test="deploy-scheme-empty"> {{ tr('Своей схемы нет. Заведите её, чтобы самим задать этапы выкладки и когда задача попадает в «На проверке».') }} </p>
      <p v-if="mismatch" class="text-status-warning-fg" data-test="deploy-scheme-mismatch">{{ mismatch }}</p>
      <div v-if="canManage" class="flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="xs" data-test="deploy-scheme-test-prod" @click="start('test-prod')">{{ tr('Сначала тест, потом прод') }}</Button>
        <Button type="button" variant="outline" size="xs" data-test="deploy-scheme-prod" @click="start('prod')">{{ tr('Сразу в прод') }}</Button>
      </div>
    </template>

    <template v-else>
      <p v-if="!form.enabled" class="text-muted-foreground" data-test="deploy-scheme-off"> {{ tr('Своя схема выключена, этапы сохранены.') }} </p>
      <p v-if="!form.enabled && mismatch" class="text-status-warning-fg" data-test="deploy-scheme-mismatch">{{ mismatch }}</p>
      <ol class="space-y-2" :aria-label="tr('Этапы по порядку')">
        <li
          v-for="(stage, i) in form.stages" :key="stage.id ?? `new-${i}`" data-test="deploy-stage"
          class="space-y-1.5 rounded-md border border-border bg-background/60 p-2"
        >
          <div class="flex items-center gap-1.5">
            <span class="w-4 shrink-0 text-center text-muted-foreground">{{ i + 1 }}</span>
            <input v-model="stage.name" :class="field" class="flex-1" maxlength="40" :aria-label="tr('Название этапа {v0}', { v0: i + 1 })" data-test="stage-name" :disabled="!canManage" />
            <DevSelect
              v-model="stage.kind" :options="STAGE_KIND_OPTIONS.map((o) => ({ ...o, label: tr(o.label) }))" :disabled="!canManage"
              :aria-label="tr('Вид этапа {v0}', { v0: i + 1 })" data-test="stage-kind"
              class="h-7 w-28 shrink-0 border-control bg-background px-2 text-xs shadow-none"
            />
            <template v-if="canManage">
              <Button type="button" variant="outline" size="icon-xs" class="shrink-0 disabled:pointer-events-auto" :disabled="i === 0" :aria-label="tr('Поднять этап «{v0}»', { v0: stage.name })" :title="tr('Раньше')" @click="move(i, -1)">↑</Button>
              <Button type="button" variant="outline" size="icon-xs" class="shrink-0 disabled:pointer-events-auto" :disabled="i === form.stages.length - 1" :aria-label="tr('Опустить этап «{v0}»', { v0: stage.name })" :title="tr('Позже')" @click="move(i, 1)">↓</Button>
              <Button type="button" variant="outline" size="icon-xs" class="shrink-0 [&_svg:not(.v5b-glass-icon)]:size-3" :aria-label="tr('Убрать этап «{v0}»', { v0: stage.name })" :title="tr('Убрать этап')" data-test="stage-remove" @click="form.stages.splice(i, 1)"><X class="size-3" /></Button>
            </template>
          </div>
          <div v-for="(target, j) in stage.targets" :key="j" class="flex flex-wrap items-center gap-1.5 pl-5" data-test="deploy-target">
            <DevSelect
              v-if="manyRepos" v-model="target.repoId" :options="repoOptionsFor(target.repoId)" :disabled="!canManage"
              :aria-label="tr('Репозиторий')" data-test="target-repo"
              class="h-7 w-full border-control bg-background px-2 text-xs shadow-none"
            />
            <input v-model="target.branch" :class="field" class="w-28 flex-1 font-mono" list="deploy-branches" :placeholder="tr('ветка')" :aria-label="tr('Ветка')" data-test="target-branch" :disabled="!canManage" />
            <span class="text-muted-foreground" aria-hidden="true">→</span>
            <input v-model="target.environment" :class="field" class="w-36 flex-[2] font-mono" list="deploy-environments" :placeholder="tr('окружение GitLab')" :aria-label="tr('Окружение GitLab')" data-test="target-environment" :disabled="!canManage" />
            <Button v-if="canManage && stage.targets.length > 1" type="button" variant="outline" size="icon-xs" class="shrink-0 [&_svg:not(.v5b-glass-icon)]:size-3" :aria-label="tr('Убрать строку')" :title="tr('Убрать строку')" @click="stage.targets.splice(j, 1)"><X class="size-3" /></Button>
          </div>
          <Button
            v-if="canManage && data.repos.some((r) => !stage.targets.some((t) => t.repoId === r.id)) && data.repos.length > 1"
            type="button" variant="ghost" size="xs"
            class="ml-5 h-auto min-h-6 whitespace-normal px-1.5 py-0.5 text-left text-xs font-normal text-muted-foreground hover:text-foreground"
            data-test="target-add" @click="addTarget(stage)"
          >{{ tr('+ своя ветка и окружение для репозитория') }}</Button>
        </li>
      </ol>
      <datalist id="deploy-branches"><option v-for="b in branches" :key="b" :value="b" /></datalist>
      <datalist id="deploy-environments"><option v-for="e in environments" :key="e" :value="e" /></datalist>
      <Button v-if="canManage && form.stages.length < MAX_STAGES" type="button" variant="outline" size="xs" data-test="stage-add" @click="form.stages = addStage(form.stages)">{{ tr('+ Этап') }}</Button>

      <div class="space-y-1">
        <span class="block text-muted-foreground">{{ tr('Задача «На проверке», когда') }}</span>
        <DevSelect
          v-model="form.reviewOn" :options="reviews" :disabled="!canManage"
          :aria-label="tr('Задача «На проверке», когда')" data-test="review-on"
          class="h-7 w-full border-control bg-background px-2 text-xs shadow-none"
        />
      </div>
      <p class="text-xs text-muted-foreground"> {{ tr('«Готово» ставит человек: когда код дойдёт до последнего этапа, ERP подскажет это в задаче. Если у доски есть своя таблица «Правила GitLab MR → статус», для MR действует она.') }} </p>
      <p v-if="data.heirs?.length" class="text-xs text-muted-foreground" data-test="deploy-scheme-heirs"> {{ tr('Эту схему берут и проекты продукта без своей, если в ней описаны все их репозитории:') }} {{ projectNames(data.heirs) }}. {{ tr(ONLY_VISIBLE) }} {{ tr('Изменения подействуют на них со следующих событий GitLab.') }} </p>
      <p v-if="unseen.length" class="text-xs text-status-warning-fg" data-test="deploy-scheme-unseen"> {{ tr('GitLab ещё не сообщал о выкладках в') }} {{ unseen.join(', ') }}{{ tr('. Проверьте имя и что оно указано в environment файла .gitlab-ci.yml — иначе этап не наступит.') }} </p>
      <p v-if="problem && dirty" class="text-destructive" data-test="deploy-scheme-problem">{{ problem }}</p>
      <div v-if="canManage" class="flex flex-wrap justify-end gap-2">
        <Button
          v-if="data.parentProduct && !data.mismatch && !data.productScheme" type="button" variant="outline" size="xs"
          class="mr-auto h-auto min-h-7 max-w-full whitespace-normal py-1 text-left disabled:pointer-events-auto"
          data-test="deploy-scheme-take"
          :title="tr('Своя схема сохранится, но действовать не будет')" :disabled="dirty || saving" @click="takeFromProduct"
        >{{ tr('Брать у продукта «') }}{{ data.parentProduct.title }}»</Button>
        <Button v-if="dirty" type="button" variant="outline" size="xs" data-test="deploy-scheme-cancel" @click="accept(data)">{{ tr('Отменить') }}</Button>
        <Button
          type="submit" variant="default" size="xs" data-test="deploy-scheme-save"
          :disabled="!dirty || !!problem || saving"
        >{{ saving ? tr('Сохраняю…') : tr('Сохранить схему') }}</Button>
      </div>
      <p v-else class="text-muted-foreground">{{ tr('Менять может тот, кто вправе править проект.') }}</p>
    </template>
  </form>
</template>
