import { bypassQuery, runWithAccount } from './db.js';

/*
 * Основной аккаунт для публичных входящих: вебхуки почты, мессенджеров и GitLab
 * приходят без сессии, поэтому контекста аккаунта у них нет.
 *
 * Без контекста пул ставит недействительный аккаунт 0, RLS отдаёт пусто, и
 * accountId() падает «Нет аккаунта — запустите seed». В тестах этого не видно:
 * при NODE_ENV=test db.ts подставляет аккаунт 1, и обработчик без контекста
 * проходит. Так почтовый вебхук отвечал 500 на любое письмо на боевом, а тесты
 * оставались зелёными.
 *
 * Сам аккаунт ищем через bypass — это единственный запрос мимо RLS; вся работа
 * вебхука идёт уже в runWithAccount (правило из docs/agent/security.md).
 */
export async function primaryAccountId(): Promise<number> {
  const r = await bypassQuery<{ id: number }>('SELECT id FROM accounts ORDER BY id LIMIT 1');
  const id = r.rows[0]?.id;
  if (id == null) throw Object.assign(new Error('Нет аккаунта'), { status: 500 });
  return Number(id);
}

/** Выполнить работу публичного вебхука в контексте основного аккаунта. */
export async function inPrimaryAccount<T>(fn: (acc: number) => Promise<T>): Promise<T> {
  const acc = await primaryAccountId();
  return runWithAccount(acc, () => fn(acc));
}
