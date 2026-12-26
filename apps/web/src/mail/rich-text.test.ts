// @vitest-environment happy-dom
//
// Ссылки в теле письма. Клик по ним не должен уносить человека из приложения:
// почта — рабочий экран с открытой веткой, и уход по ссылке в той же вкладке
// закрывает всё, что он читал.
import { describe, expect, test } from 'vitest';
import { sanitizeHtml, sanitizeMailBody } from './rich-text';

// Образцы даны в блочной обёртке, как в настоящих письмах: happy-dom теряет
// корневой inline-узел при разборе фрагмента, и голый <a> до проверки не доезжает.
const attrOf = (html: string, name: string, selector = 'a'): string | null => {
  const el = new DOMParser().parseFromString(html, 'text/html').querySelector(selector);
  return el ? el.getAttribute(name) : null;
};

describe('sanitizeHtml: ссылки письма', () => {
  test('внешняя ссылка открывается в новой вкладке', () => {
    const out = sanitizeHtml('<p><a href="https://example.com/apply">Подать заявку</a></p>');

    expect(attrOf(out, 'target')).toBe('_blank');
  });

  test('новая вкладка не получает доступ к открывшему окну', () => {
    const out = sanitizeHtml('<div><a href="http://example.com/a">Ссылка</a></div>');

    expect(attrOf(out, 'rel')).toBe('noopener noreferrer');
  });

  test('ссылка внутри табличной вёрстки рассылки тоже открывается в новой вкладке', () => {
    const out = sanitizeHtml(
      '<table><tr><td><a href="https://example.com/x" style="color:#fff">Подать →</a></td></tr></table>',
    );

    expect(attrOf(out, 'target')).toBe('_blank');
  });

  test('чужой target у ссылки письма не сохраняется', () => {
    const out = sanitizeHtml('<div><a href="https://example.com/a" target="_self">Ссылка</a></div>');

    expect(attrOf(out, 'target')).toBe('_blank');
  });

  test('mailto и tel остаются без вкладки — их открывает система', () => {
    const mail = sanitizeHtml('<div><a href="mailto:a@example.com">написать</a></div>');
    const tel = sanitizeHtml('<div><a href="tel:+79000000017">позвонить</a></div>');

    expect(attrOf(mail, 'target')).toBeNull();
    expect(attrOf(tel, 'target')).toBeNull();
  });

  test('ссылка на data:-страницу остаётся без адреса', () => {
    const out = sanitizeHtml(
      '<div><a href="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==">клик</a></div>',
    );

    expect(attrOf(out, 'href')).toBeNull();
  });

  test('относительная ссылка письма остаётся без адреса', () => {
    const out = sanitizeHtml('<div><a href="/record/1">наша страница</a></div>');

    expect(attrOf(out, 'href')).toBeNull();
  });

  test('href обычной ссылки сохраняется целиком', () => {
    const url = 'https://email.example.com/c/eJxNjs?u=1&x=2';
    const out = sanitizeHtml(`<div><a href="${url.replace('&', '&amp;')}">Проверить</a></div>`);

    expect(attrOf(out, 'href')).toBe(url);
  });
});

// Рассылки верстают письма абсолютным позиционированием («холст» 600×1200 с
// координатами каждого блока). Без ограничения такой блок отсчитывается от окна
// браузера и ложится белым полотном поверх всего приложения, а карточка письма
// остаётся пустой — письмо SberUnity (id 1300 на боевом) именно так и делало.
describe('sanitizeHtml: вёрстка письма не вылезает наружу', () => {
  test('фиксированное позиционирование становится обычным потоком', () => {
    const out = sanitizeHtml('<p>письмо</p><div style="position:fixed;top:0;left:0;width:100%;height:100%">шапка</div>');

    expect(attrOf(out, 'style', 'div')).not.toContain('fixed');
  });

  test('холст письма встаёт в поток, а не поверх приложения', () => {
    const out = sanitizeHtml('<p>письмо</p><div style="position:absolute;top:0;left:0;width:600px">холст</div>');

    expect(attrOf(out, 'style', 'div')).not.toContain('absolute');
  });

  test('любое position (включая relative и обфускацию pos\\69 tion: fixed) вырезается allowlist-ом', () => {
    const rel = sanitizeHtml('<p>письмо</p><div style="position:relative;top:2px;color:#333">сдвиг</div>');
    expect(attrOf(rel, 'style', 'div')).not.toContain('position');
    expect(attrOf(rel, 'style', 'div')).not.toContain('relative');
    expect(attrOf(rel, 'style', 'div')).toContain('color:#333');

    const obf = sanitizeHtml('<p>письмо</p><div style="pos\\69 tion: fixed; color: #111">обфускация</div>');
    expect(attrOf(obf, 'style', 'div')).not.toContain('position');
    expect(attrOf(obf, 'style', 'div')).not.toContain('fixed');
    expect(attrOf(obf, 'style', 'div')).toContain('color:#111');
  });

  test('остальные свойства блока сохраняются', () => {
    const out = sanitizeHtml('<p>письмо</p><div style="position:absolute;width:600px;background-color:#fff">холст</div>');

    expect(attrOf(out, 'style', 'div')).toContain('width:600px');
    expect(attrOf(out, 'style', 'div')).toContain('background-color:#fff');
  });

  test('прилипающий блок письма тоже обезвреживается', () => {
    const out = sanitizeHtml('<p>письмо</p><div style="position:sticky;top:0">панель</div>');

    expect(attrOf(out, 'style', 'div')).toBeNull();
  });

  test('CSS-экранирование \\75 rl(...), expression(), javascript: и @import жёстко вырезаются', () => {
    const urlObf = sanitizeHtml('<div><p style="color:red;background-color:\\75 rl(https://evil.example/leak.gif)">x</p></div>');
    expect(urlObf).not.toContain('evil.example');
    expect(urlObf).not.toContain('url(');
    expect(urlObf).toContain('color:red');

    const expr = sanitizeHtml('<div><p style="width:expr\\65 ssion(alert(1));font-weight:bold">x</p></div>');
    expect(expr).not.toContain('expression');
    expect(expr).toContain('font-weight:bold');

    const jsVal = sanitizeHtml('<div><p style="color:jav\\61 script:alert(1);font-style:italic">x</p></div>');
    expect(jsVal).not.toContain('javascript');
    expect(jsVal).toContain('font-style:italic');

    const atImp = sanitizeHtml('<div><p style="@\\69 mport url(https://evil.example/a.css);padding:4px">x</p></div>');
    expect(atImp).not.toContain('import');
    expect(atImp).toContain('padding:4px');
  });

  test('display разрешает безопасные значения и вырезает display:none', () => {
    const safe = sanitizeHtml('<div><span style="display:inline-block;color:green">ok</span></div>');
    expect(attrOf(safe, 'style', 'span')).toContain('display:inline-block');

    const hidden = sanitizeHtml('<div><span style="display:none;color:green">hide</span></div>');
    expect(attrOf(hidden, 'style', 'span')).not.toContain('none');
    expect(attrOf(hidden, 'style', 'span')).toContain('color:green');
  });
});

// Аудит почты 16.10.2026, L3: картинки с чужих серверов грузились сами (по ним
// отправитель видит, что письмо открыли), а встроенные cid-картинки не
// показывались в тексте вовсе.
describe('sanitizeMailBody: картинки письма', () => {
  test('картинка с чужого сервера не грузится, пока её не разрешили', () => {
    const out = sanitizeMailBody('<div><img src="https://track.example/p.gif"></div>', { remoteImages: false, cidImages: true });

    expect(out.blockedRemote).toBe(1);
    expect(attrOf(out.html, 'src', 'img')).toBeNull();
    expect(attrOf(out.html, 'data-blocked-src', 'img')).toBe('');
  });

  test('после «Показать картинки» адрес на месте', () => {
    const out = sanitizeMailBody('<div><img src="https://cdn.example/logo.png"></div>', { remoteImages: true, cidImages: true });

    expect(out.blockedRemote).toBe(0);
    expect(attrOf(out.html, 'src', 'img')).toBe('https://cdn.example/logo.png');
  });

  test('встроенная картинка остаётся с пометкой cid — её подставит письмо', () => {
    const out = sanitizeMailBody('<div><img src="cid:<logo@sig>"></div>', { remoteImages: false, cidImages: true });

    expect(attrOf(out.html, 'data-cid', 'img')).toBe('logo@sig');
    expect(attrOf(out.html, 'src', 'img')).toBeNull();
  });

  test('в обычной очистке (окно письма) cid-картинки по-прежнему убираются', () => {
    expect(sanitizeHtml('<div><img src="cid:logo@sig">текст</div>')).not.toContain('<img');
  });
});

describe('sanitizeMailBody: фон из CSS', () => {
  test('фон по адресу в style не грузится, пока картинки не разрешили', () => {
    const out = sanitizeMailBody('<div><p style="color:red;background:url(https://t.example/p.gif)">x</p></div>', { remoteImages: false, cidImages: true });

    expect(out.blockedRemote).toBe(1);
    expect(out.html).not.toContain('t.example');
    expect(out.html).toContain('color:red');
  });

  test('обфусцированный \\75 rl(...) в style тоже блокируется и учитывается в blockedRemote', () => {
    const out = sanitizeMailBody('<div><p style="color:red;background:\\75 rl(https://t.example/p.gif)">x</p></div>', { remoteImages: false, cidImages: true });

    expect(out.blockedRemote).toBe(1);
    expect(out.html).not.toContain('t.example');
    expect(out.html).not.toContain('url(');
    expect(out.html).toContain('color:red');
  });
});

// Фирменный логотип в оформлении письма — с нашего же адреса: прятать его
// за «Показать картинки», как пиксель рассылки, незачем (22.10.2026).
describe('свой фирменный логотип при чтении письма', () => {
  test('показывается сразу, чужая картинка — по кнопке', () => {
    const own = `${window.location.origin}/mail-brands/primary.png`;
    const out = sanitizeMailBody(`<p>.</p><img src="${own}"><img src="https://tracker.example/p.png">`,
      { remoteImages: false, cidImages: true });
    expect(out.html).toContain(`src="${own}"`);
    expect(out.blockedRemote).toBe(1);
  });
});

describe('sanitizeMailBody: очистка Outlook replmarker и текстовых [cid:...]', () => {
  test('удаляет текстовый replmarker и [cid:image...], не трогая встроенные <img>', () => {
    const out = sanitizeMailBody(
      '<div><p>replmarker</p><p>Добрый день! [cid:image001.png@01DB1234]</p><img src="cid:logo@sig"></div>',
      { remoteImages: false, cidImages: true },
    );
    expect(out.html).not.toMatch(/replmarker/i);
    expect(out.html).not.toContain('[cid:image001');
    expect(out.html).toContain('Добрый день!');
    expect(attrOf(out.html, 'data-cid', 'img')).toBe('logo@sig');
  });
});

