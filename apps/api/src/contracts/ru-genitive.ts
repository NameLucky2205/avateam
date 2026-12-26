// Родительный падеж должности и ФИО — подсказка для «в лице кого».
//
// ЕГРЮЛ отдаёт руководителя в именительном падеже: «ГЕНЕРАЛЬНЫЙ ДИРЕКТОР»,
// «Петров Иван Сергеевич». В преамбуле договора нужен родительный:
// «в лице Генерального директора Петрова Ивана Сергеевича». Склонять
// фамилии без словаря надёжно нельзя (несклоняемые, иностранные, беглые
// гласные), поэтому это именно подсказка: форма показывает её в поле, которое
// человек читает и правит перед созданием договора. Правила — частые случаи;
// где правило не уверено, слово остаётся как есть: несклонённое слово человек
// заметит, а склонённое неверно — нет.

const VOWELS = 'аеёиоуыэюя';
const isVowel = (ch: string | undefined): boolean => !!ch && VOWELS.includes(ch);

type Gender = 'm' | 'f' | null;

/** Пол по отчеству: -ич/-оглы — мужской, -на/-кызы — женский; нет отчества — неизвестен. */
export function genderOf(patronymic: string | undefined): Gender {
  const p = (patronymic ?? '').toLowerCase();
  if (/(ич|оглы|улы)$/.test(p)) return 'm';
  if (/(на|кызы|гызы)$/.test(p)) return 'f';
  return null;
}

/** Регистр первого слова сохраняем: «Иванов» → «Иванова», а не «иванова». */
function withEnding(word: string, cut: number, ending: string): string {
  return word.slice(0, word.length - cut) + ending;
}

function surnameGenitive(word: string, gender: Gender): string {
  const w = word.toLowerCase();
  if (gender === 'f') {
    if (/(ова|ева|ёва|ина|ына)$/.test(w)) return withEnding(word, 1, 'ой');
    if (/(ская|цкая)$/.test(w)) return withEnding(word, 2, 'ой');
    if (/ая$/.test(w)) return withEnding(word, 2, 'ой');
    // «Сорока», «Лагода» — как существительное; «Дюма», «Золя» не трогаем: перед -а гласная.
    if (/[^аеёиоуыэюя]а$/.test(w)) return withEnding(word, 1, /[гкхжчшщ]а$/.test(w) ? 'и' : 'ы');
    return word;   // на согласную, -о, -их, -ко у женщин не склоняются
  }
  if (gender === 'm') {
    if (/(ов|ев|ёв|ин|ын)$/.test(w)) return `${word}а`;
    if (/(ский|цкий)$/.test(w)) return withEnding(word, 2, 'ого');
    if (/(ый|ой)$/.test(w)) return withEnding(word, 2, 'ого');
    if (/ий$/.test(w)) return withEnding(word, 2, 'его');
    if (/(ых|их|ко|о|е|и|у|ю|э)$/.test(w)) return word;
    // Беглая гласная: «Кузнец» → «Кузнеца», «Воронец» → «Воронца». «Швец», «Жнец» — один слог, не трогаем.
    if (/[^аеёиоуыэюя]ец$/.test(w) && w.length > 4) return withEnding(word, 2, 'ца');
    if (/[^аеёиоуыэюя]а$/.test(w)) return withEnding(word, 1, /[гкхжчшщ]а$/.test(w) ? 'и' : 'ы');
    if (/я$/.test(w)) return withEnding(word, 1, 'и');
    if (/ь$/.test(w)) return withEnding(word, 1, 'я');
    if (/й$/.test(w)) return withEnding(word, 1, 'я');
    if (!isVowel(w.at(-1))) return `${word}а`;
  }
  return word;
}

function givenNameGenitive(word: string, gender: Gender): string {
  const w = word.toLowerCase();
  if (/ия$/.test(w)) return withEnding(word, 1, 'и');                 // Мария → Марии
  if (/я$/.test(w)) return withEnding(word, 1, 'и');                  // Илья → Ильи, Наталья → Натальи
  if (/а$/.test(w)) return withEnding(word, 1, /[гкхжчшщ]а$/.test(w) ? 'и' : 'ы');   // Алена → Алены, Ольга → Ольги
  if (gender === 'f') return /ь$/.test(w) ? withEnding(word, 1, 'и') : word;          // Любовь → Любови
  if (/й$/.test(w)) return withEnding(word, 1, 'я');                  // Андрей → Андрея, Дмитрий → Дмитрия
  if (/ь$/.test(w)) return withEnding(word, 1, 'я');                  // Игорь → Игоря
  if (/ел$/.test(w) && w === 'павел') return withEnding(word, 2, 'ла');
  if (w === 'лев') return withEnding(word, 2, 'ьва');
  if (!isVowel(w.at(-1))) return `${word}а`;                           // Александр → Александра
  return word;
}

function patronymicGenitive(word: string): string {
  const w = word.toLowerCase();
  if (/ич$/.test(w)) return `${word}а`;                                // Иванович → Ивановича
  if (/на$/.test(w)) return withEnding(word, 1, 'ы');                  // Владимировна → Владимировны
  return word;                                                        // оглы, кызы
}

/** «Смирнов Алексей Петрович» → «Смирнова Алексея Петровича». Не три слова — как есть. */
export function personGenitive(fullName: string): string {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length !== 3) return parts.join(' ');
  const [surname, name, patronymic] = parts as [string, string, string];
  const gender = genderOf(patronymic);
  if (!gender) return parts.join(' ');
  // Двойная фамилия склоняется по частям: «Римский-Корсаков» → «Римского-Корсакова».
  const surnameG = surname.split('-').map((part) => surnameGenitive(part, gender)).join('-');
  return `${surnameG} ${givenNameGenitive(name, gender)} ${patronymicGenitive(patronymic)}`;
}

const POST_NOUNS: Readonly<Record<string, string>> = {
  директор: 'директора', президент: 'президента', председатель: 'председателя', руководитель: 'руководителя',
  управляющий: 'управляющего', управляющая: 'управляющей', заместитель: 'заместителя', начальник: 'начальника',
  глава: 'главы', ректор: 'ректора', директора: 'директора',
};

function postWordGenitive(word: string): string {
  const w = word.toLowerCase();
  if (Object.hasOwn(POST_NOUNS, w)) return POST_NOUNS[w]!;
  if (/(ый|ой)$/.test(w)) return `${w.slice(0, -2)}ого`;            // генеральный → генерального
  if (/ий$/.test(w)) return `${w.slice(0, -2)}его`;                  // исполняющий → исполняющего
  return w;
}

const capitalize = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * «ГЕНЕРАЛЬНЫЙ ДИРЕКТОР» → «Генерального директора». Склоняется начало до
 * первого существительного-должности включительно: «директор по развитию» —
 * «директора по развитию», хвост остаётся как есть.
 */
export function postGenitive(post: string): string {
  const words = post.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const out: string[] = [];
  let done = false;
  for (const word of words) {
    if (done) { out.push(word); continue; }
    out.push(postWordGenitive(word));
    if (Object.hasOwn(POST_NOUNS, word)) done = true;
  }
  return capitalize(out.join(' '));
}

/** «Генеральный директор» из «ГЕНЕРАЛЬНЫЙ ДИРЕКТОР»: ЕГРЮЛ пишет должности прописными. */
export function postTitle(post: string): string {
  return capitalize(post.trim().toLowerCase().replace(/\s+/g, ' '));
}

/**
 * Подсказка «в лице кого»: должность и ФИО в родительном падеже и основание
 * полномочий. Устав — умолчание для руководителя из ЕГРЮЛ; доверенность
 * человек впишет сам.
 */
export function signerSuggestion(post: string | null, fullName: string | null): string | null {
  if (!fullName?.trim()) return null;
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  const gender = parts.length === 3 ? genderOf(parts[2]) : null;
  const who = [post?.trim() ? postGenitive(post) : '', personGenitive(fullName)].filter(Boolean).join(' ');
  const acting = gender === 'f' ? 'действующей' : 'действующего';
  return `${who}, ${acting} на основании Устава`;
}
