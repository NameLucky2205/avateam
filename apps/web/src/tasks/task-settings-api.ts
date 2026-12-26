export type TaskPreset = 'bug' | 'spec' | 'retro';
export interface TaskTemplateNode { title: string; checklist: string[]; children: TaskTemplateNode[]; preset?: TaskPreset }
export interface TaskTemplate {
  id: number | TaskPreset;
  name: string;
  body: TaskTemplateNode;
  createdBy: number | null;
  projectId: number | null;
}
export interface CompletionPolicy { children: 'confirm' | 'block' | 'allow'; checklist: 'allow' | 'block' }
export interface CompletionPolicies { types: Record<string, CompletionPolicy>; projects: Record<string, CompletionPolicy> }

export async function taskSettingsRequest<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  return req<T>(`/api/tasks/${path}`, {
    method,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}
import { req } from '../http';
