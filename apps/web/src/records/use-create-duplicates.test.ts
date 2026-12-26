import { describe, expect, it, vi, beforeEach } from 'vitest';
import { nextTick, ref } from 'vue';

const searchRecords = vi.fn();
vi.mock('../api', () => ({ api: { searchRecords: (...a: unknown[]) => searchRecords(...a) } }));

const { useCreateDuplicates } = await import('./use-create-duplicates');

function setup() {
  const title = ref('');
  const dup = useCreateDuplicates({
    enabled: () => true,
    typeKey: () => 'counterparty',
    title: () => title.value,
    inn: () => '',
  });
  return { title, dup };
}

describe('проверка дублей перед «Создать» (GitLab #112)', () => {
  beforeEach(() => {
    searchRecords.mockReset();
    searchRecords.mockResolvedValue({ data: [{ id: 60817, title: 'QA-TEST E контрагент', data: {} }] });
  });

  it('клик сразу после ввода дожидается проверки и видит дубль', async () => {
    const { title, dup } = setup();
    title.value = 'QA-TEST E контрагент';
    await nextTick();
    expect(dup.hits.value).toEqual([]); // пауза в наборе ещё не прошла
    const found = await dup.settle();
    expect(found.map((h) => h.id)).toEqual([60817]);
    expect(searchRecords).toHaveBeenCalledTimes(1);
  });

  it('без ввода проверять нечего — settle не ходит на сервер', async () => {
    const { dup } = setup();
    await nextTick();
    expect(await dup.settle()).toEqual([]);
    expect(searchRecords).not.toHaveBeenCalled();
  });

  it('уже идущая проверка не повторяется', async () => {
    vi.useFakeTimers();
    try {
      const { title, dup } = setup();
      title.value = 'QA-TEST E контрагент';
      await nextTick();
      vi.advanceTimersByTime(400); // проверка стартовала сама
      const found = await dup.settle();
      expect(found).toHaveLength(1);
      expect(searchRecords).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
