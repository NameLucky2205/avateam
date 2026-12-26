// Клиент API безопасности зависимостей (GitLab #450).
import { req } from '../http';

export interface OpenVulnerabilityItem {
  id: number;
  key: string;
  title: string;
  advisoryId: string;
  packageName: string | null;
  ecosystem: string | null;
  severity: 'P0' | 'P1';
  fixedVersion: string | null;
  advisoryUrl: string | null;
  projectId: number | null;
  projectName: string | null;
  statusName: string | null;
  createdAt: string;
}

export interface SecurityVulnSummary {
  totalOpen: number;
  criticalCount: number;
  highCount: number;
  items: OpenVulnerabilityItem[];
}

export const devSecurityApi = {
  summary: (q: { projectId?: number; releaseId?: number } = {}) => {
    const params = new URLSearchParams();
    if (q.projectId != null) params.set('projectId', String(q.projectId));
    if (q.releaseId != null) params.set('releaseId', String(q.releaseId));
    const qs = params.toString();
    return req<SecurityVulnSummary>(`/api/dev/security/vulnerabilities/summary${qs ? `?${qs}` : ''}`);
  },
};
