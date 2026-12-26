/**
 * Заголовок вкладки браузера.
 *
 * Во всех вкладках стояло «AVATEAM»: с тремя открытыми записями нужную искали
 * перебором, а закладка не говорила, куда ведёт. Заголовок называет открытое,
 * а при закрытии возвращается к имени системы.
 */
const BASE_TITLE = 'Team ERP';

/** Поставить заголовок вкладки. null — вернуть имя системы. */
export function setTabTitle(text: string | null): void {
  const clean = (text ?? '').replace(/\s+/g, ' ').trim();
  document.title = clean ? `${clean} · ${BASE_TITLE}` : BASE_TITLE;
}
