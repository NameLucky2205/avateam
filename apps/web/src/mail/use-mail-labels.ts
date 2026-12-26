// Слайс меток/ярлыков модуля «Почта».
// Выделяется из use-mail ради когезии. Хранит список меток и активную метку-
// фильтр, умеет создавать/редактировать/удалять метки и назначать метку письму
// (с оптимистичным патчем в открытой ветке). Оперирует общими refs стора через
// колбэки. Без any, иммутабельные обновления.
import { computed, ref, type ComputedRef, type Ref } from 'vue';
import { api, type MailLabel } from '../api';
import { toast } from '@/components/ui/sonner';
import { t } from '@/i18n';

/** Зависимости слайса: патч меток в списке/ветке + перезагрузка данных. */
export interface LabelsDeps {
  reloadList: () => Promise<void>;
  reloadFolders: () => Promise<void>;
  /** Иммутабельно проставить labelIds треду в списке (оптимистично). */
  patchThreadLabels: (threadId: string, labelIds: readonly number[]) => void;
  /** Иммутабельно проставить labelIds письму в открытой ветке (оптимистично). */
  patchMessageLabels: (messageId: number, labelIds: readonly number[]) => void;
  /** Вызывается при выборе/снятии метки в сайдбаре до перезагрузки списка. */
  onSelectLabel?: (labelId: number | null) => void;
}

/** Публичный интерфейс слайса меток (часть MailStore). */
export interface LabelsSlice {
  readonly labels: Ref<MailLabel[]>;
  readonly activeLabel: Ref<number | null>;
  readonly labelsLoading: Ref<boolean>;
  readonly activeLabelName: ComputedRef<string | null>;
  loadLabels: () => Promise<void>;
  selectLabel: (labelId: number | null) => void;
  createLabel: (name: string, color: string) => Promise<void>;
  updateLabel: (id: number, patch: { name?: string; color?: string }) => Promise<void>;
  deleteLabel: (id: number) => Promise<void>;
  /** Назначить/снять метку конкретному письму открытой ветки. */
  assignMessageLabel: (
    messageId: number,
    labelId: number,
    on: boolean,
    currentLabelIds: readonly number[],
  ) => Promise<void>;
}

export function createLabelsSlice(deps: LabelsDeps): LabelsSlice {
  const labels = ref<MailLabel[]>([]);
  const activeLabel = ref<number | null>(null);
  const labelsLoading = ref(false);

  const activeLabelName = computed<string | null>(() => {
    const id = activeLabel.value;
    if (id == null) return null;
    return labels.value.find((l) => l.id === id)?.name ?? null;
  });

  async function loadLabels(): Promise<void> {
    labelsLoading.value = true;
    try {
      labels.value = await api.mail.labels();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t('Не удалось загрузить метки'));
    } finally {
      labelsLoading.value = false;
    }
  }

  function selectLabel(labelId: number | null): void {
    const next = activeLabel.value === labelId ? null : labelId;
    activeLabel.value = next;
    deps.onSelectLabel?.(next);
    // Метка — серверное условие отбора: список отдаёт последние 100 переписок,
    // и без перезагрузки метка искалась бы только внутри них.
    void deps.reloadList();
  }

  async function createLabel(name: string, color: string): Promise<void> {
    const trimmed = name.trim();
    if (!trimmed) {
      toast.error(t('Введите название метки'));
      return;
    }
    try {
      const created = await api.mail.createLabel(trimmed, color);
      labels.value = [...labels.value, created];
      toast.success(t('Метка создана'));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t('Не удалось создать метку'));
    }
  }

  async function updateLabel(id: number, patch: { name?: string; color?: string }): Promise<void> {
    if (patch.name != null && !patch.name.trim()) {
      toast.error(t('Название метки не может быть пустым'));
      return;
    }
    try {
      const updated = await api.mail.updateLabel(id, patch);
      labels.value = labels.value.map((l) => (l.id === id ? updated : l));
      toast.success(t('Метка обновлена'));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t('Не удалось обновить метку'));
    }
  }

  async function deleteLabel(id: number): Promise<void> {
    try {
      await api.mail.deleteLabel(id);
      labels.value = labels.value.filter((l) => l.id !== id);
      if (activeLabel.value === id) activeLabel.value = null;
      toast.success(t('Метка удалена'));
      // Письма могли потерять метку — перечитываем список.
      await deps.reloadList();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t('Не удалось удалить метку'));
    }
  }

  async function assignMessageLabel(
    messageId: number,
    labelId: number,
    on: boolean,
    currentLabelIds: readonly number[],
  ): Promise<void> {
    // Оптимистичный патч метки письму в открытой ветке.
    const next = on
      ? Array.from(new Set([...currentLabelIds, labelId]))
      : currentLabelIds.filter((id) => id !== labelId);
    deps.patchMessageLabels(messageId, next);
    try {
      await api.mail.assignLabel(messageId, labelId, on);
      await Promise.all([deps.reloadList(), deps.reloadFolders()]);
    } catch (e) {
      deps.patchMessageLabels(messageId, currentLabelIds);
      toast.error(e instanceof Error ? e.message : t('Не удалось изменить метку'));
    }
  }

  return {
    labels,
    activeLabel,
    labelsLoading,
    activeLabelName,
    loadLabels,
    selectLabel,
    createLabel,
    updateLabel,
    deleteLabel,
    assignMessageLabel,
  };
}
