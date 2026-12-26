// Адрес ящика, который форма подставляет из логина.
//
// Логин-почта («a@b.c») давал «a@b.c@avateam.ru» — адрес с двумя «@», и сервер
// заводил такой ящик (жучок №234). Логин годится в адрес, только если в нём
// латиница, цифры и «._-» — то же правило, что users.localPart на сервере;
// иначе адрес не подставляем, и сервер выдаёт user<номер>@avateam.ru.

const LOCAL_PART = /^[a-z0-9._-]+$/;

export function suggestMailbox(login: string, domain: string): string {
  const local = login.trim().toLowerCase();
  return local && LOCAL_PART.test(local) ? `${local}@${domain}` : '';
}

/** Логин непуст, но в адрес не годится — форма объясняет, какой адрес будет. */
export function loginUnfitForMailbox(login: string): boolean {
  const local = login.trim();
  return local.length > 0 && suggestMailbox(local, 'x.y') === '';
}
