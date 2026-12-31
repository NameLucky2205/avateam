<script setup lang="ts">
/**
 * «Дубли клиентов»: карточки контрагентов с одним ИНН. Пока у ИНН две
 * карточки, документы 1С ни с одной не сопоставляются — счета клиента не видны.
 * Администратор выбирает, какую карточку оставить (предложена та, где больше
 * ссылок), и объединяет. Группы с разными КПП по умолчанию не отмечены: это
 * могут быть филиалы. Логика — inn-duplicates.ts на сервере.
 */
import { computed, ref, watch } from 'vue';
import type { InnDuplicateGroup } from '@avateam/shared';
import { confirmAction } from '@/lib/action-help';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import ActionHelp from '@/components/ActionHelp.vue';
import { workflowApi } from './api';
import { errorText } from './format';
import { recordPath } from '@/records/record-link';
import { t, tp } from '@/i18n';

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ 'update:open': [value: boolean]; done: [message: string] }>();

const groups = ref<InnDuplicateGroup[]>([]);
/** ИНН → id карточки, которую оставляем. */
const keep = ref<Record<string, number>>({});
/** ИНН групп, отмеченных к объединению. */
const chosen = ref<Set<string>>(new Set());
const loading = ref(false);
const merging = ref(false);
const error = ref('');
const failures = ref<string[]>([]);

const selected = computed(() => groups.value.filter(group => chosen.value.has(group.inn)));
const removing = computed(() => selected.value.reduce((sum, group) => sum + group.cards.length - 1, 0));
const help = computed(() => ({
  effect: t('В Корзину уйдёт дублей: {v0}; сделки, договоры, обращения, люди, документы 1С и лента переедут в оставленную карточку, пустые поля заполнятся из дубля. Затем документы 1С сопоставятся заново.', { v0: removing.value }),
  scope: t('Отмечено групп: {v0}. Названия оставленных карточек не меняются.', { v0: selected.value.length }),
  undo: t('Дубль можно восстановить из Корзины в течение 30 дней, но переехавшие ссылки останутся у оставленной карточки.'),
}));

function reset(list: InnDuplicateGroup[]): void {
  groups.value = list;
  keep.value = Object.fromEntries(list.map(group => [group.inn, group.suggestedTargetId]));
  chosen.value = new Set();
}
async function load(): Promise<void> {
  loading.value = true; error.value = ''; failures.value = [];
  try { reset((await workflowApi.innDuplicates()).groups); }
  catch (caught) { error.value = errorText(caught); groups.value = []; }
  finally { loading.value = false; }
}
function toggle(inn: string): void {
  const next = new Set(chosen.value);
  if (next.has(inn)) next.delete(inn); else next.add(inn);
  chosen.value = next;
}
async function merge(): Promise<void> {
  if (!selected.value.length || merging.value) return;
  const groupsCount = selected.value.length;
  const cardsCount = selected.value.reduce((sum, group) => sum + group.cards.length, 0);
  const confirmed = await confirmAction(
    t('Объединить {v0} ({v1}, в Корзину уйдёт {v2})?', {
      v0: `${groupsCount} ${tp(groupsCount, ['группу', 'группы', 'групп'], ['group', 'groups'])}`,
      v1: `${cardsCount} ${tp(cardsCount, ['карточку', 'карточки', 'карточек'], ['card', 'cards'])}`,
      v2: removing.value,
    }),
    help.value,
    { destructive: true, confirmLabel: t('Объединить') },
  );
  if (!confirmed || !selected.value.length || merging.value) return;
  merging.value = true; error.value = ''; failures.value = [];
  try {
    const result = await workflowApi.mergeInnDuplicates(selected.value.map(group => {
      const targetId = keep.value[group.inn] ?? group.suggestedTargetId;
      return { targetId, sourceIds: group.cards.map(card => card.id).filter(id => id !== targetId) };
    }));
    reset(result.groups);
    failures.value = result.failed.map(item => `#${item.sourceId}: ${item.error}`);
    const failedSuffix = result.failed.length ? t(', не удалось: {v0}', { v0: result.failed.length }) : '';
    emit('done', t('Объединено дублей: {v0}{v1}', { v0: result.merged, v1: failedSuffix }));
  } catch (caught) { error.value = errorText(caught); }
  finally { merging.value = false; }
}
watch(() => props.open, open => { if (open) void load(); });
</script>

<template>
  <Dialog :open="open" @update:open="value => { if (!merging) emit('update:open', value) }">
    <DialogContent class="max-w-3xl">
      <DialogHeader>
        <DialogTitle>{{ t('Дубли клиентов') }}</DialogTitle>
        <DialogDescription>{{ t('У одного ИНН несколько карточек — документы 1С не сопоставляются ни с одной, и счета клиента не видны в сделках.') }}</DialogDescription>
      </DialogHeader>
      <div class="dw-form">
        <p v-if="loading" class="dw-muted" role="status">{{ t('Ищем дубли…') }}</p>
        <p v-else-if="!groups.length && !error" class="dw-muted">{{ t('Дублей нет: у каждого ИНН одна карточка.') }}</p>
        <div v-else-if="groups.length" class="dw-table-scroll" style="max-height:420px;overflow-y:auto">
          <table class="dw-table">
            <thead><tr><th></th><th>{{ t('ИНН') }}</th><th>{{ t('Какую карточку оставить') }}</th></tr></thead>
            <tbody>
              <tr v-for="group in groups" :key="group.inn">
                <td><input type="checkbox" :checked="chosen.has(group.inn)" :disabled="merging" :aria-label="t('Объединить карточки ИНН {v0}', { v0: group.inn })" @change="toggle(group.inn)"></td>
                <td>{{ group.inn }}<div v-if="group.kppConflict" class="dw-error">{{ t('разные КПП — возможно, филиалы') }}</div></td>
                <td>
                  <label v-for="card in group.cards" :key="card.id" class="flex items-start gap-2 py-0.5">
                    <input v-model="keep[group.inn]" type="radio" :name="`keep-${group.inn}`" :value="card.id" :disabled="merging">
                    <span>
                      <a :href="recordPath(card.id)" target="_blank" rel="noopener">{{ card.title }}</a>
                      <span class="dw-muted"> · #{{ card.id }}<template v-if="card.kpp"> {{ t('· КПП') }} {{ card.kpp }}</template> {{ t('· ссылок') }} {{ card.references }}<template v-if="card.id === group.suggestedTargetId"> {{ t('· предложена') }}</template></span>
                    </span>
                  </label>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <ActionHelp v-if="selected.length" v-bind="help" />
        <p v-for="item in failures" :key="item" class="dw-error">{{ item }}</p>
        <p v-if="error" class="dw-error" role="alert">{{ error }}</p>
        <div class="dw-dialog-footer">
          <Button type="button" variant="outline" :disabled="merging" @click="emit('update:open', false)">{{ t('Закрыть') }}</Button>
          <Button type="button" variant="destructive" :disabled="!selected.length || loading || merging" @click="merge">{{ merging ? t('Объединяем…') : t('Объединить {v0}', { v0: `${selected.length} ${tp(selected.length, ['группу', 'группы', 'групп'], ['group', 'groups'])}` }) }}</Button>
        </div>
      </div>
    </DialogContent>
  </Dialog>
</template>
