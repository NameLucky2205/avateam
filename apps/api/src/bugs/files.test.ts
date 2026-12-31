import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';

const state = vi.hoisted(() => ({
  auth: {
    userId: 5,
    accountId: 7,
    sessionId: 1,
    role: 'owner' as 'owner' | 'admin' | 'member',
    login: 'owner',
    name: 'Owner',
    isStaff: true,
  },
}));

const mocks = vi.hoisted(() => ({
  poolQuery: vi.fn(),
  tx: vi.fn(),
  accountId: vi.fn(async () => 7),
  dropUnreferenced: vi.fn(async () => 1),
  putFile: vi.fn(),
  fileExists: vi.fn(async () => true),
  isRecordAuditor: vi.fn(async () => false),
  assertMayChangeTask: vi.fn(async () => undefined),
}));

vi.mock('../db.js', () => ({
  pool: { query: mocks.poolQuery },
  tx: mocks.tx,
}));
vi.mock('../metamodel.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../metamodel.js')>();
  return {
    ...actual,
    accountId: mocks.accountId,
  };
});
vi.mock('../files/gc.js', () => ({
  dropUnreferenced: mocks.dropUnreferenced,
}));
vi.mock('../files/storage.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../files/storage.js')>();
  return {
    ...actual,
    putFile: mocks.putFile,
    exists: mocks.fileExists,
  };
});
vi.mock('../records/assignees.js', () => ({
  isRecordAuditor: mocks.isRecordAuditor,
}));
vi.mock('../records/rights.js', () => ({
  assertMayChangeTask: mocks.assertMayChangeTask,
}));
vi.mock('../auth/middleware.js', () => ({
  requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    (req as express.Request & { auth?: unknown }).auth = { ...state.auth };
    next();
  },
  viewerOf: () => ({ userId: state.auth.userId, role: state.auth.role, isStaff: state.auth.isStaff }),
}));

const { deleteBugFile, isSafeStorageKey, resolveBugFile } = await import('./files.js');
const { bugReportsRouter } = await import('../bug-reports.js');

beforeEach(() => {
  vi.clearAllMocks();
  state.auth = {
    userId: 5,
    accountId: 7,
    sessionId: 1,
    role: 'owner',
    login: 'owner',
    name: 'Owner',
    isStaff: true,
  };
  mocks.accountId.mockResolvedValue(7);
  mocks.fileExists.mockResolvedValue(true);
  mocks.isRecordAuditor.mockResolvedValue(false);
  mocks.assertMayChangeTask.mockResolvedValue(undefined);
});

describe('deleteBugFile — транзакционное удаление зеркального вложения и уборка с диска (#515)', () => {
  it('в одной транзакции удаляет bug_report_files и зеркало в record_attachments строго по taskId репорта, пишет аудит в record_actions, а dropUnreferenced зовёт только после COMMIT', async () => {
    const order: string[] = [];
    const storageKey = 'ab/cd/' + '1'.repeat(64);
    const versionKey = 'versions/ab/11111111-1111-1111-1111-111111111111';

    const client = {
      query: vi.fn(async (sql: string, params?: unknown[]) => {
        if (sql.includes('DELETE FROM bug_report_files')) {
          order.push('DELETE_BUG_FILE');
          expect(params).toEqual([34, 12, 7]);
          return { rows: [] };
        }
        if (sql.includes('DELETE FROM record_attachments')) {
          order.push('DELETE_MIRROR_ATTACHMENT');
          expect(sql).toContain('record_id = $3');
          expect(params).toEqual([91, 7, 501, 'bug_file:34']);
          return { rows: [] };
        }
        if (sql.includes('FROM bug_report_files f')) {
          order.push('SELECT_BUG_FILE');
          expect(params).toEqual([34, 12, 7]);
          return {
            rows: [{ id: 34, filename: 'shot.png', storageKey, createdBy: 5, taskId: '501' }],
          };
        }
        if (sql.includes('FROM record_attachments')) {
          order.push('SELECT_MIRROR_ATTACHMENT');
          expect(sql).toContain('record_id = $2');
          expect(params).toEqual([7, 501, 'bug_file:34']);
          return {
            rows: [{ id: 91, filename: 'shot.png', storageKey, uploadedBy: 5, isHidden: false }],
          };
        }
        if (sql.includes('FROM record_attachment_versions')) {
          order.push('SELECT_MIRROR_VERSIONS');
          expect(params).toEqual([7, 91]);
          return {
            rows: [{ versionNo: 2, filename: 'shot-v2.png', storageKey: versionKey, uploadedBy: 5 }],
          };
        }
        if (sql.includes('INSERT INTO record_actions')) {
          order.push('AUDIT_RECORD_ACTION');
          expect(params?.[0]).toBe(501);
          expect(params?.[1]).toBe(5);
          expect(params?.[2]).toBe('удалил файл «shot-v2.png»');
          expect(JSON.parse(String(params?.[3]))).toEqual({
            kind: 'attachment',
            action: 'removed',
            attachmentId: 91,
            reportId: 12,
            fileId: 34,
          });
          return { rows: [] };
        }
        throw new Error(`Unexpected SQL: ${sql}`);
      }),
    };

    mocks.tx.mockImplementationOnce(async (fn: (c: typeof client) => Promise<unknown>) => {
      order.push('BEGIN');
      const result = await fn(client);
      order.push('COMMIT');
      return result;
    });
    mocks.dropUnreferenced.mockImplementationOnce(async () => {
      order.push('DROP_UNREFERENCED');
      return 2;
    });

    await expect(deleteBugFile(12, 34, { actor: { userId: 5, role: 'owner' }, isBugManager: true })).resolves.toBe(true);

    expect(order).toEqual([
      'BEGIN',
      'SELECT_BUG_FILE',
      'SELECT_MIRROR_ATTACHMENT',
      'SELECT_MIRROR_VERSIONS',
      'DELETE_BUG_FILE',
      'DELETE_MIRROR_ATTACHMENT',
      'AUDIT_RECORD_ACTION',
      'COMMIT',
      'DROP_UNREFERENCED',
    ]);
    expect(mocks.dropUnreferenced).toHaveBeenCalledWith([storageKey, versionKey]);
  });

  it('не трогает record_attachments, если у репорта нет связанного diagnostics.taskId', async () => {
    const storageKey = 'ab/cd/' + '2'.repeat(64);
    const client = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes('FROM bug_report_files f')) {
          return { rows: [{ id: 34, filename: 'shot.png', storageKey, createdBy: 10, taskId: null }] };
        }
        if (sql.includes('DELETE FROM bug_report_files')) return { rows: [] };
        throw new Error(`Unexpected SQL: ${sql}`);
      }),
    };
    mocks.tx.mockImplementationOnce(async (fn: (c: typeof client) => Promise<unknown>) => fn(client));

    await expect(
      deleteBugFile(12, 34, { actor: { userId: 10, role: 'member' }, isBugManager: false }),
    ).resolves.toBe(true);

    expect(client.query.mock.calls.some(([sql]) => String(sql).includes('record_attachments'))).toBe(false);
    expect(mocks.dropUnreferenced).toHaveBeenCalledWith([storageKey]);
  });

  it('блокирует с 403 не-менеджера при попытке удалить чужое вложение (например, файл админа)', async () => {
    const client = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes('FROM bug_report_files f')) {
          return {
            rows: [{ id: 34, filename: 'admin.png', storageKey: 'aa/bb/' + '3'.repeat(64), createdBy: 1, taskId: '501' }],
          };
        }
        throw new Error(`Unexpected SQL: ${sql}`);
      }),
    };
    mocks.tx.mockImplementationOnce(async (fn: (c: typeof client) => Promise<unknown>) => fn(client));

    await expect(
      deleteBugFile(12, 34, { actor: { userId: 10, role: 'member' }, isBugManager: false }),
    ).rejects.toMatchObject({ status: 403 });

    expect(client.query).toHaveBeenCalledTimes(1);
    expect(mocks.dropUnreferenced).not.toHaveBeenCalled();
  });

  it('блокирует с 403 не-менеджера при удалении зеркального вложения, если он наблюдатель (auditor) на связанной задаче', async () => {
    mocks.isRecordAuditor.mockResolvedValueOnce(true);
    const client = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes('FROM bug_report_files f')) {
          return {
            rows: [{ id: 34, filename: 'own.png', storageKey: 'aa/bb/' + '4'.repeat(64), createdBy: 10, taskId: '501' }],
          };
        }
        if (sql.includes('FROM record_attachments')) {
          return {
            rows: [{ id: 91, filename: 'own.png', storageKey: 'aa/bb/' + '4'.repeat(64), uploadedBy: 10, isHidden: false }],
          };
        }
        if (sql.includes('FROM record_attachment_versions')) return { rows: [] };
        throw new Error(`Unexpected SQL: ${sql}`);
      }),
    };
    mocks.tx.mockImplementationOnce(async (fn: (c: typeof client) => Promise<unknown>) => fn(client));

    await expect(
      deleteBugFile(12, 34, { actor: { userId: 10, role: 'member' }, isBugManager: false }),
    ).rejects.toMatchObject({ status: 403 });

    expect(mocks.isRecordAuditor).toHaveBeenCalledWith(501, 10);
    expect(client.query.mock.calls.some(([sql]) => String(sql).includes('DELETE'))).toBe(false);
    expect(mocks.dropUnreferenced).not.toHaveBeenCalled();
  });

  it('блокирует с 403 не-менеджера, если связанная задача недоступна для редактирования (403/404 от assertMayChangeTask)', async () => {
    mocks.assertMayChangeTask.mockRejectedValueOnce(Object.assign(new Error('Запись не найдена'), { status: 404 }));
    const client = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes('FROM bug_report_files f')) {
          return {
            rows: [{ id: 34, filename: 'own.png', storageKey: 'aa/bb/' + '5'.repeat(64), createdBy: 10, taskId: '501' }],
          };
        }
        if (sql.includes('FROM record_attachments')) {
          return {
            rows: [{ id: 91, filename: 'own.png', storageKey: 'aa/bb/' + '5'.repeat(64), uploadedBy: 10, isHidden: false }],
          };
        }
        if (sql.includes('FROM record_attachment_versions')) return { rows: [] };
        throw new Error(`Unexpected SQL: ${sql}`);
      }),
    };
    mocks.tx.mockImplementationOnce(async (fn: (c: typeof client) => Promise<unknown>) => fn(client));

    await expect(
      deleteBugFile(12, 34, { actor: { userId: 10, role: 'member' }, isBugManager: false }),
    ).rejects.toMatchObject({ status: 403 });

    expect(mocks.assertMayChangeTask).toHaveBeenCalledWith(501, 10, { requireExisting: true });
    expect(client.query.mock.calls.some(([sql]) => String(sql).includes('DELETE'))).toBe(false);
    expect(mocks.dropUnreferenced).not.toHaveBeenCalled();
  });

  it('блокирует с 403 не-менеджера, если у зеркального вложения есть более новая версия, загруженная другим пользователем', async () => {
    const client = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes('FROM bug_report_files f')) {
          return {
            rows: [{ id: 34, filename: 'own.png', storageKey: 'aa/bb/' + '6'.repeat(64), createdBy: 10, taskId: '501' }],
          };
        }
        if (sql.includes('FROM record_attachments')) {
          return {
            rows: [{ id: 91, filename: 'own.png', storageKey: 'aa/bb/' + '6'.repeat(64), uploadedBy: 10, isHidden: false }],
          };
        }
        if (sql.includes('FROM record_attachment_versions')) {
          return {
            rows: [{ versionNo: 2, filename: 'edited-by-admin.png', storageKey: 'versions/aa/v2', uploadedBy: 1 }],
          };
        }
        throw new Error(`Unexpected SQL: ${sql}`);
      }),
    };
    mocks.tx.mockImplementationOnce(async (fn: (c: typeof client) => Promise<unknown>) => fn(client));

    await expect(
      deleteBugFile(12, 34, { actor: { userId: 10, role: 'member' }, isBugManager: false }),
    ).rejects.toMatchObject({ status: 403 });

    expect(client.query.mock.calls.some(([sql]) => String(sql).includes('DELETE'))).toBe(false);
    expect(mocks.dropUnreferenced).not.toHaveBeenCalled();
  });

  it('разрешает не-менеджеру удалить собственное вложение и его зеркало, если есть право правки связанной задачи и нет чужих версий', async () => {
    const storageKey = 'aa/bb/' + '7'.repeat(64);
    const client = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes('DELETE FROM bug_report_files')) return { rows: [] };
        if (sql.includes('DELETE FROM record_attachments')) return { rows: [] };
        if (sql.includes('INSERT INTO record_actions')) return { rows: [] };
        if (sql.includes('FROM bug_report_files f')) {
          return { rows: [{ id: 34, filename: 'own.png', storageKey, createdBy: 10, taskId: '501' }] };
        }
        if (sql.includes('FROM record_attachments')) {
          return { rows: [{ id: 91, filename: 'own.png', storageKey, uploadedBy: 10, isHidden: false }] };
        }
        if (sql.includes('FROM record_attachment_versions')) {
          return { rows: [{ versionNo: 2, filename: 'own-v2.png', storageKey: 'versions/aa/own-v2', uploadedBy: 10 }] };
        }
        throw new Error(`Unexpected SQL: ${sql}`);
      }),
    };
    mocks.tx.mockImplementationOnce(async (fn: (c: typeof client) => Promise<unknown>) => fn(client));

    await expect(
      deleteBugFile(12, 34, { actor: { userId: 10, role: 'member' }, isBugManager: false }),
    ).resolves.toBe(true);

    expect(mocks.isRecordAuditor).toHaveBeenCalledWith(501, 10);
    expect(mocks.assertMayChangeTask).toHaveBeenCalledWith(501, 10, { requireExisting: true });
    expect(client.query.mock.calls.some(([sql]) => String(sql).includes('INSERT INTO record_actions'))).toBe(true);
    expect(mocks.dropUnreferenced).toHaveBeenCalledWith([storageKey, 'versions/aa/own-v2']);
  });

  it('возвращает false и не трогает record_attachments и диск, если файл в репорте не найден', async () => {
    const client = {
      query: vi.fn(async () => ({ rows: [] })),
    };
    mocks.tx.mockImplementationOnce(async (fn: (c: typeof client) => Promise<unknown>) => fn(client));

    await expect(deleteBugFile(12, 999)).resolves.toBe(false);

    expect(client.query).toHaveBeenCalledTimes(1);
    expect(mocks.dropUnreferenced).not.toHaveBeenCalled();
  });

  it('не удаляет файл с диска при откате транзакции и переводит FK 23503 в 409', async () => {
    mocks.tx.mockRejectedValueOnce(Object.assign(new Error('fk'), { code: '23503' }));

    await expect(deleteBugFile(12, 34)).rejects.toMatchObject({ status: 409 });
    expect(mocks.dropUnreferenced).not.toHaveBeenCalled();
  });

  it('отсеивает path-traversal ключи в isSafeStorageKey, deleteBugFile и resolveBugFile', async () => {
    for (const bad of ['', '..', '../secret', 'ab/../../etc/passwd', '/etc/passwd', 'ab\\cd\\file', 'ab/cd\0ef', './ab/cd']) {
      expect(isSafeStorageKey(bad), `должен отвергать «${bad}»`).toBe(false);
    }
    expect(isSafeStorageKey('ab/cd/' + 'f'.repeat(64))).toBe(true);
    expect(isSafeStorageKey('versions/ab/uuid-1234')).toBe(true);

    const client = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes('FROM bug_report_files f')) {
          return { rows: [{ id: 34, filename: 'bad.png', storageKey: '../../etc/passwd', createdBy: 5, taskId: null }] };
        }
        return { rows: [] };
      }),
    };
    mocks.tx.mockImplementationOnce(async (fn: (c: typeof client) => Promise<unknown>) => fn(client));

    await expect(deleteBugFile(12, 34)).resolves.toBe(true);
    expect(mocks.dropUnreferenced).not.toHaveBeenCalled();

    mocks.poolQuery.mockResolvedValueOnce({
      rows: [{ filename: 'x.png', mimeType: 'image/png', storageKey: '../escape' }],
    });
    await expect(resolveBugFile(12, 34)).resolves.toBeNull();
    expect(mocks.fileExists).not.toHaveBeenCalled();
  });
});

describe('DELETE /api/bug-reports/:id/files/:fileId — валидация параметров и контроль прав (#515)', () => {
  it('отклоняет некорректные и path-traversal параметры с 404, блокирует не-менеджера на чужом файле с 403 и удаляет валидное вложение с 200', async () => {
    const app = express();
    app.use('/api', bugReportsRouter);
    app.use((err: Error & { status?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      res.status(err.status ?? 500).json({ error: err.message });
    });

    const server: Server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address();
    const base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;

    try {
      // assertCanSee находит репорт
      mocks.poolQuery.mockResolvedValue({ rows: [{ reporterId: 5 }] });

      for (const badPath of [
        '/api/bug-reports/12/files/0',
        '/api/bug-reports/12/files/-5',
        '/api/bug-reports/12/files/1e2',
        '/api/bug-reports/12/files/..%2F..%2Fetc',
        '/api/bug-reports/1e2/files/34',
      ]) {
        const res = await fetch(`${base}${badPath}`, { method: 'DELETE' });
        expect(res.status, badPath).toBe(404);
      }
      expect(mocks.tx).not.toHaveBeenCalled();

      // Не-менеджер (member, автор репорта, не bugAssignee) пытается удалить файл админа -> 403
      state.auth = {
        userId: 10,
        accountId: 7,
        sessionId: 2,
        role: 'member',
        login: 'reporter',
        name: 'Reporter',
        isStaff: true,
      };
      mocks.poolQuery.mockImplementation(async (sql: string) => {
        if (sql.includes('SELECT reporter_id')) return { rows: [{ reporterId: 10 }] };
        if (sql.includes("key = 'bug_assignee'")) return { rows: [{ uid: '99' }] };
        if (sql.includes('FROM users WHERE id = $1')) return { rows: [{ id: 99 }] };
        return { rows: [] };
      });
      const deniedClient = {
        query: vi.fn(async (sql: string) => {
          if (sql.includes('FROM bug_report_files f')) {
            return {
              rows: [{ id: 34, filename: 'admin.png', storageKey: 'aa/bb/' + 'a'.repeat(64), createdBy: 1, taskId: '501' }],
            };
          }
          throw new Error(`Unexpected SQL: ${sql}`);
        }),
      };
      mocks.tx.mockImplementationOnce(async (fn: (c: typeof deniedClient) => Promise<unknown>) => fn(deniedClient));

      const deniedRes = await fetch(`${base}/api/bug-reports/12/files/34`, { method: 'DELETE' });
      expect(deniedRes.status).toBe(403);
      expect(mocks.dropUnreferenced).not.toHaveBeenCalled();

      // Владелец удаляет файл со связанной задачей -> 200
      state.auth = {
        userId: 5,
        accountId: 7,
        sessionId: 1,
        role: 'owner',
        login: 'owner',
        name: 'Owner',
        isStaff: true,
      };
      mocks.poolQuery.mockResolvedValue({ rows: [{ reporterId: 5 }] });

      const validKey = 'aa/bb/' + 'a'.repeat(64);
      const client = {
        query: vi.fn(async (sql: string) => {
          if (sql.includes('FROM bug_report_files f')) {
            return { rows: [{ id: 34, filename: 'ok.png', storageKey: validKey, createdBy: 10, taskId: '501' }] };
          }
          if (sql.includes('FROM record_attachments')) {
            return { rows: [{ id: 91, filename: 'ok.png', storageKey: validKey, uploadedBy: 10, isHidden: false }] };
          }
          return { rows: [] };
        }),
      };
      mocks.tx.mockImplementationOnce(async (fn: (c: typeof client) => Promise<unknown>) => fn(client));

      const okRes = await fetch(`${base}/api/bug-reports/12/files/34`, { method: 'DELETE' });
      expect(okRes.status).toBe(200);
      await expect(okRes.json()).resolves.toEqual({ ok: true });
      expect(mocks.dropUnreferenced).toHaveBeenCalledWith([validKey]);

      // Участник, назначенный ответственным за баги (bugAssigneeId), может удалить чужой файл -> 200
      mocks.dropUnreferenced.mockClear();
      state.auth = {
        userId: 99,
        accountId: 7,
        sessionId: 3,
        role: 'member',
        login: 'triage',
        name: 'Triage Lead',
        isStaff: true,
      };
      mocks.poolQuery.mockImplementation(async (sql: string) => {
        if (sql.includes('SELECT reporter_id')) return { rows: [{ reporterId: 10 }] };
        if (sql.includes("key = 'bug_assignee'")) return { rows: [{ uid: '99' }] };
        if (sql.includes('FROM users WHERE id = $1')) return { rows: [{ id: 99 }] };
        return { rows: [] };
      });
      const assigneeClient = {
        query: vi.fn(async (sql: string) => {
          if (sql.includes('DELETE FROM bug_report_files')) return { rows: [] };
          if (sql.includes('DELETE FROM record_attachments')) return { rows: [] };
          if (sql.includes('INSERT INTO record_actions')) return { rows: [] };
          if (sql.includes('FROM bug_report_files f')) {
            return { rows: [{ id: 34, filename: 'reporter.png', storageKey: validKey, createdBy: 10, taskId: '501' }] };
          }
          if (sql.includes('FROM record_attachments')) {
            return { rows: [{ id: 91, filename: 'reporter.png', storageKey: validKey, uploadedBy: 10, isHidden: false }] };
          }
          return { rows: [] };
        }),
      };
      mocks.tx.mockImplementationOnce(async (fn: (c: typeof assigneeClient) => Promise<unknown>) => fn(assigneeClient));

      const assigneeRes = await fetch(`${base}/api/bug-reports/12/files/34`, { method: 'DELETE' });
      expect(assigneeRes.status).toBe(200);
      await expect(assigneeRes.json()).resolves.toEqual({ ok: true });
      expect(mocks.dropUnreferenced).toHaveBeenCalledWith([validKey]);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
