// 日付で移る覆い。ページに出ているのは末尾の「日付」一語だけで、押すとその月のカレンダーが出る。
// 記述のある日だけが押せて、無い日は薄いまま動かない（手元の確認サーバでは、書く画面がそこを入口にする）。
// 日の一覧は /days.json（日付だけの小さな配列）を最初に開いたときに一度だけ読む。
// 覆いの体裁も閉じ方も、呼び出しの鍵があることも、検索（assets/search.js）に揃えてある。
// ボタンは hidden にしてあり、動かせるときだけ出す（開けない一語をページに残さない）。
(() => {
  /** @type {HTMLButtonElement | null} */
  const trigger = document.querySelector('.jump-open');
  /** @type {HTMLDialogElement | null} */
  const dlg = document.querySelector('dialog.jump');
  if (!trigger || !dlg || !dlg.showModal || !window.fetch) return;
  const title = /** @type {HTMLAnchorElement} */ (dlg.querySelector('.jump-title'));
  const grid = /** @type {HTMLElement} */ (dlg.querySelector('.jump-grid'));
  const prev = /** @type {HTMLButtonElement} */ (dlg.querySelector('.jump-prev'));
  const next = /** @type {HTMLButtonElement} */ (dlg.querySelector('.jump-next'));
  trigger.hidden = false;

  const DOW = ['日', '月', '火', '水', '木', '金', '土'];

  // 今いる日と月。canonical から取り、ホーム（最新の日を出すが、パスには日付がない）では日付の行から取る。
  const canon = document.head.querySelector('link[rel="canonical"]')?.getAttribute('href');
  const here = new URL(canon || location.href, location.href).pathname;
  const shown = /** @type {HTMLTimeElement | null} */ (document.querySelector('main.day time[datetime]'))?.dateTime || '';
  const hereDay = here.match(/^\/(\d{4})\/(\d{2})\/(\d{2})\/$/)?.slice(1).join('-') || shown;
  const hereMonth = hereDay.slice(0, 7) || here.match(/^\/(\d{4})\/(\d{2})\/$/)?.slice(1).join('-') || '';

  /** @type {Set<string>} */
  let days = new Set(); // 記述のある日（Set）
  /** @type {string[]} */
  let months = [];    // 記述のある月。暦順
  let cur = '';
  /** @type {Promise<void> | null} */
  let loading = null;
  const load = () => loading || (loading = fetch('/days.json')
    .then(r => r.json())
    .then((/** @type {string[]} */ list) => {
      days = new Set(list);
      months = [...new Set(list.map(d => d.slice(0, 7)))];
    })
    .catch(() => { days = new Set(); months = []; }));

  function render() {
    const mi = months.indexOf(cur);
    prev.disabled = mi <= 0;
    next.disabled = mi < 0 || mi >= months.length - 1;
    title.textContent = cur;
    title.href = `/${cur.replace('-', '/')}/`; // 月の見出しはその月の一覧へのリンク

    const [y, m] = cur.split('-').map(Number);
    const lead = new Date(y, m - 1, 1).getDay();  // その月の 1 日の曜日
    const last = new Date(y, m, 0).getDate();     // 前月の 0 日 = その月の末日
    let html = DOW.map(d => `<span class="jump-dow">${d}</span>`).join('');
    html += '<span class="d"></span>'.repeat(lead);
    for (let d = 1; d <= last; d++) {
      const iso = `${cur}-${String(d).padStart(2, '0')}`;
      html += days.has(iso)
        ? `<a${iso === hereDay ? ' class="is-here"' : ''} href="/${iso.replaceAll('-', '/')}/">${d}</a>`
        : `<span class="d" data-date="${iso}">${d}</span>`;
    }
    grid.innerHTML = html;
  }

  // 月の繰りは記述のある月だけを辿る（空の月は出さない）
  const step = (/** @type {number} */ n) => {
    const to = months[months.indexOf(cur) + n];
    if (!to) return;
    // 焦点が日の上にあったなら、描き直しで消える。新しい月の最初の日に置き直す。
    const held = grid.contains(document.activeElement);
    cur = to;
    render();
    if (held) grid.querySelector('a')?.focus();
  };

  const open = () => {
    if (dlg.open) return;
    dlg.showModal();
    load().then(() => {
      if (!months.length) return;
      cur = months.includes(hereMonth) ? hereMonth : months[months.length - 1];
      render();
      // 既定では最初の焦点が「‹」に乗って枠が浮く。今いる日（無ければその月の最後の日）に移す。
      // 月を繰るときは焦点をそのまま「‹」「›」に残すので、ここでしかやらない。
      const days = [...grid.querySelectorAll('a')];
      /** @type {HTMLElement} */ (grid.querySelector('a.is-here') || days[days.length - 1] || prev).focus();
    });
  };

  trigger.addEventListener('click', open);
  prev.addEventListener('click', () => step(-1));
  next.addEventListener('click', () => step(1));

  // 覆いの外（backdrop）を押したら閉じる。Esc は dialog 自身が閉じる
  dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); });

  // 出ているあいだは「←」「→」で月を繰り、出ていないときは「d」で開く。
  // どちらも document で拾う。dialog に付けると、月を繰ったあとに焦点の乗っていた日が
  // 描き直しで消え、そこから先のキーが dialog まで上がってこない。
  document.addEventListener('keydown', e => {
    if (dlg.open) {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      step(e.key === 'ArrowLeft' ? -1 : 1);
      return;
    }
    // 文字を打っている最中と、別の覆いが出ているときは拾わない
    if (e.key !== 'd' || e.metaKey || e.ctrlKey || e.altKey) return;
    if (document.querySelector('dialog[open]')) return;
    const t = /** @type {HTMLElement} */ (e.target);
    if (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
    e.preventDefault();
    open();
  });
})();
