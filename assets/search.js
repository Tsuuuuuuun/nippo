// 検索。ページに出ているのは末尾の「検索」一語だけで、押すか「/」で覆い（dialog）が開く。
// /search.json を一度だけ読み、絞り込みはブラウザ側でやる。
// 動かせないブラウザではボタンを出さない（hidden のまま）ので、引けない窓は残らない。
/** @typedef {{ d: string, h: string, a: string, t: string }} Hit lib/render.ts の searchIndex が書き出す形 */
/** @typedef {Hit & { n: string, nh: string }} Row 畳んだ文字を足したもの */
(() => {
  /** @type {HTMLButtonElement | null} */
  const trigger = document.querySelector('.search-open');
  /** @type {HTMLDialogElement | null} */
  const dlg = document.querySelector('dialog.search');
  if (!trigger || !dlg || !dlg.showModal || !window.fetch) return;
  const input = /** @type {HTMLInputElement} */ (dlg.querySelector('.search-input'));
  const panel = /** @type {HTMLElement} */ (dlg.querySelector('.search-panel'));
  trigger.hidden = false;

  const MAX = 40;     // 出す件数の上限
  const BEFORE = 24;  // 抜粋で当たりの前に残す文字数
  const LEN = 90;     // 抜粋の長さ

  /** @type {Record<string, string>} */
  const ENTITY = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
  const esc = (/** @type {string} */ s) => s.replace(/[&<>"]/g, c => ENTITY[c]);

  // 表記のゆれを畳む（全角半角・大文字小文字・カタカナひらがな）。
  // 一文字ずつ、長さを変えないように畳む。元の文と位置がずれると抜粋と強調の位置が合わなくなる。
  const kana = (/** @type {string} */ c) => c >= 'ァ' && c <= 'ヶ' ? String.fromCharCode(c.charCodeAt(0) - 0x60) : c;
  const norm = (/** @type {string} */ s) => Array.from(s).map(c => {
    const n = kana(c.normalize('NFKC').toLowerCase());
    return n.length === c.length ? n : c;
  }).join('');

  /** @type {Row[] | null} */
  let rows = null;
  /** @type {Promise<void> | null} */
  let loading = null;
  const load = () => loading || (loading = fetch('/search.json')
    .then(r => r.json())
    .then((/** @type {Hit[]} */ list) => { rows = list.map(r => ({ ...r, n: norm(r.t), nh: norm(r.h) })); })
    .catch(() => { rows = []; }));

  // 最初に当たった位置の前後を切り出し、その範囲の中の当たりをすべて包む
  /** @param {Row} row @param {string[]} terms */
  function snippet(row, terms) {
    let at = Infinity;
    for (const t of terms) {
      const i = row.n.indexOf(t);
      if (i >= 0 && i < at) at = i;
    }
    const from = at === Infinity ? 0 : Math.max(0, at - BEFORE); // 見出しだけに当たったら本文は頭から
    const text = row.t.slice(from, from + LEN);
    const flat = row.n.slice(from, from + LEN);

    const spans = [];
    for (const t of terms) {
      for (let i = flat.indexOf(t); i >= 0; i = flat.indexOf(t, i + t.length)) spans.push([i, i + t.length]);
    }
    spans.sort((a, b) => a[0] - b[0]);

    let out = '';
    let pos = 0;
    for (const [s, e] of spans) {
      if (s < pos) continue; // 重なった当たりは先のものを優先
      out += esc(text.slice(pos, s)) + '<mark>' + esc(text.slice(s, e)) + '</mark>';
      pos = e;
    }
    out += esc(text.slice(pos));
    return (from > 0 ? '…' : '') + out + (from + LEN < row.t.length ? '…' : '');
  }

  // 一件が一つの見出し。飛び先は日ページの中のその見出し。
  /** @param {Row} row @param {string[]} terms */
  function hitHtml(row, terms) {
    return `<a class="hit" href="/${row.d.replaceAll('-', '/')}/${row.a ? '#' + encodeURIComponent(row.a) : ''}">` +
      `<span class="hit-head">${row.d}${row.h ? ' ' + esc(row.h) : ''}</span>` +
      (row.t ? `<span class="hit-text">${snippet(row, terms)}</span>` : '') + `</a>`;
  }

  function render() {
    // 打ち込みのほうは位置を気にしないので、先に普通の NFKC も掛ける（半角の「ﾊﾞ」を「バ」に畳むため）
    const terms = norm(input.value.normalize('NFKC')).split(/\s+/).filter(Boolean);
    if (!terms.length || !rows) { clear(); return; }

    const hits = rows.filter(r => terms.every(t => r.n.includes(t) || r.nh.includes(t)));
    panel.innerHTML = hits.length
      ? `<p class="search-count">${hits.length}件${hits.length > MAX ? `（上から${MAX}件）` : ''}</p>` +
        hits.slice(0, MAX).map(r => hitHtml(r, terms)).join('')
      : `<p class="search-count">見つからない</p>`;
    panel.hidden = false;
    panel.scrollTop = 0;
  }

  function clear() {
    panel.hidden = true;
    panel.innerHTML = '';
  }

  const open = () => {
    if (dlg.open) { input.select(); return; }
    dlg.showModal();
    input.focus();
    input.select();
    load().then(() => { if (input.value.trim()) render(); });
  };

  const hits = () => [...panel.querySelectorAll('.hit')];
  /** @param {number} step */
  function move(step) {
    const list = hits();
    if (!list.length) return;
    const now = list.findIndex(a => a.classList.contains('is-on'));
    const next = list[Math.max(0, Math.min(list.length - 1, now < 0 ? (step > 0 ? 0 : list.length - 1) : now + step))];
    list.forEach(a => a.classList.toggle('is-on', a === next));
    next.scrollIntoView({ block: 'nearest' });
  }

  trigger.addEventListener('click', open);
  input.addEventListener('input', () => { load().then(render); });

  // 覆いの外（backdrop）を押したら閉じる。Esc は dialog 自身が閉じる
  dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); });

  // 変換中のキーは IME のもの。Safari は確定の Enter を isComposing が false になってから送るので、229 も見る
  const composing = (/** @type {KeyboardEvent} */ e) => e.isComposing || e.keyCode === 229;

  input.addEventListener('keydown', e => {
    if (composing(e)) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (panel.hidden) return;
      e.preventDefault();
      move(e.key === 'ArrowDown' ? 1 : -1);
    } else if (e.key === 'Enter') {
      /** @type {HTMLAnchorElement | null} */
      const go = panel.querySelector('.hit.is-on') || panel.querySelector('.hit');
      if (go) { e.preventDefault(); location.href = go.href; }
    } else if (e.key === 'Escape') {
      // type="search" の入力欄が Esc を食べてしまい、dialog 自身の取り消しまで届かない
      e.preventDefault();
      dlg.close();
    }
  });

  // どこからでも「/」か ⌘K で開く（文字を打っている最中は拾わない）
  document.addEventListener('keydown', e => {
    const cmdK = (e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'k';
    const slash = e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey;
    if (!cmdK && !slash) return;
    if (dlg.open && composing(e)) return; // 検索欄で「・」などを打っている
    const t = /** @type {HTMLElement} */ (e.target);
    if (!dlg.open && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    if (!dlg.open && document.querySelector('dialog[open]')) return; // 別の覆いが出ているときは拾わない
    e.preventDefault();
    open();
  });
})();
