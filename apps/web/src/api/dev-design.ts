// Клиент API пути дизайна задачи: связь «ждёт макет», кадр Figma и согласование (GitLab #430).
import { req } from '../http';

export interface DesignReadinessWarning {
  code: 'design_task_open' | 'design_not_approved';
  level: 'warning';
  blocking: false;
  message: string;
}

export interface LinkedDesignTask {
  id: number;
  key: string;
  title: string;
  statusName: string | null;
  statusKey: string | null;
  closed: boolean;
  hidden?: boolean;
}

export interface TaskDesignSpec {
  recordId: number;
  designTaskId: number | null;
  designTask: LinkedDesignTask | null;
  figmaUrl: string | null;
  approvedBy: number | null;
  approvedByName: string | null;
  approvedAt: string | null;
  warning: DesignReadinessWarning | null;
  canEdit: boolean;
  canApprove: boolean;
}

export interface UpdateTaskDesignPayload {
  designTaskId?: number | null;
  figmaUrl?: string | null;
}

export const devDesignApi = {
  get: (recordId: number) =>
    req<TaskDesignSpec>(`/api/dev/tasks/${recordId}/design`),
  update: (recordId: number, body: UpdateTaskDesignPayload) =>
    req<TaskDesignSpec>(`/api/dev/tasks/${recordId}/design`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  approve: (recordId: number) =>
    req<TaskDesignSpec>(`/api/dev/tasks/${recordId}/design/approve`, {
      method: 'POST',
    }),
  clearApproval: (recordId: number) =>
    req<TaskDesignSpec>(`/api/dev/tasks/${recordId}/design/approve`, {
      method: 'DELETE',
    }),
};
