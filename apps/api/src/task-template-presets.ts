import { z } from 'zod';

export const taskPresetSchema = z.enum(['bug', 'spec', 'retro']);
export type TaskPreset = z.infer<typeof taskPresetSchema>;
export const taskTemplateIdSchema = z.union([z.number().int().positive().safe(), taskPresetSchema]);
export type TaskTemplateId = z.infer<typeof taskTemplateIdSchema>;

/** Одна форма для задачи из шаблона и репорта QA. Файлы передаются как вложения. */
export const bugTemplateFieldsSchema = z.object({
  steps: z.string().trim().min(1, 'Укажите шаги воспроизведения').max(10_000),
  expected: z.string().trim().min(1, 'Укажите ожидаемый результат').max(10_000),
  actual: z.string().trim().max(10_000).optional(),
  evidence: z.string().trim().max(10_000).optional(),
});

export function bugTemplateData(input: unknown) {
  return { ...bugTemplateFieldsSchema.parse(input), isBug: true };
}

// Стабильные ключи работают и в новом аккаунте без копирования строк между арендаторами.
export const taskPresets = {
  bug: {
    name: 'Баг',
    title: 'Исправить ошибку',
    checklist: ['Воспроизвести ошибку', 'Проверить исправление', 'Добавить регрессионный тест'],
  },
  spec: {
    name: 'ТЗ',
    title: 'Подготовить техническое задание',
    checklist: ['Описать цель и пользователей', 'Зафиксировать сценарии и ограничения', 'Согласовать критерии приёмки'],
  },
  retro: {
    name: 'Ретро',
    title: 'Провести ретроспективу',
    checklist: ['Что получилось хорошо', 'Что помешало работе', 'Какие изменения попробуем', 'Назначить ответственных и сроки'],
  },
} satisfies Record<TaskPreset, { name: string; title: string; checklist: string[] }>;
