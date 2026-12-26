<script setup lang="ts">
// «Новый релиз» (GitLab #392): название, версия и срок. Остальное заполняют в сборке.
import { computed, ref } from 'vue';
import { api } from '../api';
import type { ReleaseProduct } from '../api/dev-product-releases';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { toast } from '@/components/ui/sonner';
import DevSelect from './DevSelect.vue';
import { t } from '@/i18n';

const props = defineProps<{ products: readonly ReleaseProduct[] }>();
const open = defineModel<boolean>('open', { required: true });
const emit = defineEmits<{ created: [boardId: number] }>();

const productId = ref<number>((props.products.find((p) => !p.gaps.length) ?? props.products[0])?.id ?? 0);
const productOptions = computed(() => props.products.map((p) => ({ value: p.id, label: p.title })));
const product = computed(() => props.products.find((p) => p.id === productId.value) ?? null);
const name = ref('');
const version = ref('');
const endsOn = ref('');
const saving = ref(false);
const error = ref('');
const blocked = computed(() => !name.value.trim() || !product.value || product.value.gaps.length > 0);

async function create(): Promise<void> {
  if (saving.value || blocked.value) return;
  saving.value = true;
  error.value = '';
  try {
    const made = await api.devProductReleases.create({
      productId: product.value!.id, name: name.value.trim(), version: version.value.trim() || null, endsOn: endsOn.value || null,
    });
    toast.success(t('Релиз заведён — соберите его по шагам'));
    emit('created', made.boardId);
  } catch (e) {
    error.value = e instanceof Error ? e.message : t('Не удалось завести релиз');
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <Dialog v-model:open="open">
    <DialogContent class="max-w-md">
      <DialogHeader>
        <DialogTitle>{{ t('Новый релиз') }}</DialogTitle>
        <DialogDescription>{{ t('Появится черновик и его доска вех. Бизнес-задачу, состав и вехи заполните в сборке.') }}</DialogDescription>
      </DialogHeader>
      <form id="release-new-form" class="grid gap-3" data-test="release-new-form" @submit.prevent="create">
        <div v-if="products.length > 1" class="grid gap-1 text-xs text-muted-foreground"><span aria-hidden="true">{{ t('Продукт') }}</span>
          <DevSelect v-model="productId" :options="productOptions" :aria-label="t('Продукт')" class="h-9 text-sm text-foreground" data-test="release-new-product" />
        </div>
        <label class="grid gap-1 text-xs text-muted-foreground">{{ t('Название') }} <Input v-model="name" class="text-sm text-foreground" maxlength="120" :placeholder="t('Что выпускаем')" autofocus data-test="release-new-name" />
        </label>
        <div class="grid grid-cols-2 gap-3">
          <label class="grid gap-1 text-xs text-muted-foreground">{{ t('Версия') }} <Input v-model="version" class="text-sm text-foreground" maxlength="60" :placeholder="t('Например, 1.4')" data-test="release-new-version" />
          </label>
          <label class="grid gap-1 text-xs text-muted-foreground">{{ t('Срок') }} <Input v-model="endsOn" type="date" class="text-sm text-foreground" data-test="release-new-due" />
          </label>
        </div>
        <p v-if="product?.gaps.length" class="text-xs text-status-warning-fg" data-test="release-new-gaps"> {{ t('У продукта «') }}{{ product.title }}{{ t('» не хватает:') }} {{ product.gaps.join(', ') }}{{ t('. Заполните это в настройках проекта.') }} </p>
        <p v-if="error" role="alert" class="text-sm text-destructive">{{ error }}</p>
      </form>
      <DialogFooter>
        <Button variant="ghost" :disabled="saving" @click="open = false">{{ t('Отмена') }}</Button>
        <Button type="submit" form="release-new-form" data-test="release-new-save" :disabled="blocked || saving">{{ saving ? t('Заводим…') : t('Завести релиз') }}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
