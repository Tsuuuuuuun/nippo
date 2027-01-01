// 確認サーバが、手元から開いた HTML にだけ差し込む入力欄。site/ には入らない。
// 見出しの右の道具（検索・日付）に、手元でだけ二つ足す。
//   「＋」    今日の日報を全文で開く（まだ無ければ空）。n でも開く。今日が出ているページでは出さない
//   「鉛筆」  出ている日の日報を開く
//   日付（d）の暦で、空の日を押すとその日を開く（公開サイトでは押せない）
// 保存しても閉じない。一日の中で何度も書き足すので、閉じるまで開いたままにする。
// 閉じたとき、書いた日が出ているページなら読み直し、そうでなければその日のページへ移る。
import { enter, tab } from './edit-keys.js'

/** @typedef {{ date: string, rev: string, text: string, exists: boolean }} Day scripts/editor.ts の readDay が返す形 */
(() => {
  if (!window.fetch || !('showModal' in HTMLDialogElement.prototype)) return

  // 出ている日。ホームも最新の日を出すので、パスではなく日付（見出し、ホームでは日付の行）から取る
  const hereDay = /** @type {HTMLTimeElement | null} */ (document.querySelector('main.day time[datetime]'))?.dateTime || ''
  const atHome = location.pathname === '/'
  const dayPage = (/** @type {string} */ date) => `/${date.replaceAll('-', '/')}/`
  // 今日かどうかはサーバの時計で決まる（date を省いた GET）。ここでは「＋」を出すかにだけ使う
  const today = new Date().toLocaleDateString('sv-SE')

  /** @param {string} path @param {RequestInit} [opts] */
  async function api(path, opts) {
    const res = await fetch('/_write/' + path, opts)
    const body = await res.json().catch(() => ({}))
    if (!res.ok) throw Object.assign(new Error(body.error || `${res.status} ${res.statusText}`), { status: res.status })
    return body
  }
  // この画面で投げるのは Error だけ。api からのものには status が付く
  const asError = (/** @type {unknown} */ e) => /** @type {Error & { status?: number }} */ (e)
  /** @param {string} method @param {unknown} data */
  const send = (method, data) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) })
  const box = (/** @type {() => Storage} */ s) => ({
    get: (/** @type {string} */ k) => { try { return s().getItem(k) } catch { return null } },
    set: (/** @type {string} */ k, /** @type {string} */ v) => { try { s().setItem(k, v) } catch {} },
    del: (/** @type {string} */ k) => { try { s().removeItem(k) } catch {} },
  })
  const drafts = box(() => localStorage)
  const session = box(() => sessionStorage)

  /* ---------------- 要素 ---------------- */

  // 絵は lib/render.ts の検索・日付と同じ描き方
  const icon = (/** @type {string} */ d) => `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`
  const tools = document.querySelector('nav.tools') ?? document.body.appendChild(Object.assign(document.createElement('nav'), { className: 'tools' }))
  tools.insertAdjacentHTML('beforeend',
    (hereDay ? `<button type="button" class="edit-this" aria-label="この日を書く" data-tip="この日を書く">${icon('<path d="M4 20h4L18.5 9.5a2.12 2.12 0 0 0-3-3L5 17z"/><path d="M13.5 6.5l3 3"/>')}</button>` : '')
    + (hereDay !== today ? `<button type="button" class="edit-new" aria-label="今日を書く" data-tip="今日を書く（n）">${icon('<path d="M12 5v14M5 12h14"/>')}</button>` : ''))
  // 保存したことと「同期」は、見出しのすぐ下の行に出す
  const toastEl = document.createElement('p')
  toastEl.className = 'edit-toast'
  toastEl.setAttribute('role', 'status')
  toastEl.hidden = true
  toastEl.innerHTML = '<span class="edit-msg"></span> <button type="button" class="edit-sync">同期</button> <button type="button" class="edit-hide" aria-label="閉じる">×</button>'
  const head = document.querySelector('header.head')
  if (head) head.after(toastEl)
  else document.body.prepend(toastEl)

  const ui = document.createElement('div')
  ui.className = 'edit-ui'
  ui.innerHTML = `
    <dialog class="edit" aria-label="日報を書く">
      <div class="edit-head"><strong class="edit-date"></strong><span class="edit-note" aria-live="polite"></span></div>
      <textarea class="edit-text" aria-label="本文" autocapitalize="off" spellcheck="false"></textarea>
      <div class="edit-foot">
        <button type="button" class="edit-close">閉じる</button>
        <button type="button" class="edit-photo">写真</button>
        <button type="button" class="edit-draft" hidden>下書きを使う</button>
        <button type="button" class="edit-discard" hidden>下書きを破棄</button>
        <button type="button" class="edit-delete" hidden>削除</button>
        <button type="button" class="edit-save">保存</button>
      </div>
      <input type="file" class="edit-file" accept="image/jpeg,image/png" multiple hidden>
    </dialog>`
  document.body.append(ui)
  /** @type {<T extends HTMLElement = HTMLInputElement>(name: string) => T} */
  const $ = (name) => /** @type {any} */ (document.querySelector('.edit-' + name))
  const dlg = /** @type {HTMLDialogElement} */ (ui.querySelector('dialog'))
  /** @type {HTMLTextAreaElement} */
  const text = $('text')

  /* ---------------- 同期 ---------------- */

  // 保存しても自動では公開しない。読み直したあとも、同期するか閉じるまで出しておく
  const PENDING = 'nippo:pending'
  const toast = (/** @type {string} */ msg, { sync = true, bad = false } = {}) => {
    $('msg').textContent = msg
    $('sync').hidden = !sync
    $('toast').classList.toggle('is-bad', bad)
    $('toast').hidden = false
  }
  async function sync() {
    $('sync').disabled = true
    let last = ''
    let ok = false
    try {
      const res = await fetch('/_write/deploy', { method: 'POST' })
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || res.statusText)
      if (!res.body) throw new Error('応答が空')
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
      for (let rest = ''; ;) {
        const { value, done } = await reader.read()
        if (done) break
        const lines = (rest + value).split('\n')
        rest = lines.pop() ?? ''
        for (const line of lines) {
          if (line.startsWith('--- ')) ok = line === '--- ok'
          else if (line.trim()) toast(last = line)
        }
      }
      if (!ok) throw new Error(last || '理由が返ってこなかった')
      session.del(PENDING)
      toast('同期した', { sync: false })
    } catch (e) {
      toast(`同期に失敗した: ${asError(e).message}`, { bad: true })
    } finally {
      $('sync').disabled = false
    }
  }
  $('sync').addEventListener('click', sync)
  $('hide').addEventListener('click', () => { session.del(PENDING); $('toast').hidden = true })
  const pending = session.get(PENDING)
  if (pending) toast(pending)

  /* ---------------- 開く ---------------- */

  /** @type {Day | null} 開いている日 */
  let day = null
  let busy = false
  let armed = false
  /** 下書きを使うか破棄するかを選ぶまで true。その間は書けず、下書きにも触らない */
  let choosing = false
  /** 閉じたときの行き先。空なら動かない。今いる場所なら読み直す */
  let leaveTo = ''

  const note = (/** @type {string} */ msg, bad = false) => {
    $('note').textContent = msg
    $('note').classList.toggle('is-bad', bad)
  }
  const setBusy = (/** @type {boolean} */ on) => {
    busy = on
    for (const n of ['draft', 'discard']) $(n).disabled = on
    for (const n of ['save', 'delete', 'photo']) $(n).disabled = on || choosing
    $('close').disabled = on && Boolean(day) // Esc（cancel）と同じ。読んでいる間と、読めなかったときは閉じられる
    text.readOnly = on || choosing
  }
  let discardArmed = false
  const disarm = () => {
    armed = discardArmed = false
    $('delete').textContent = '削除'
    $('discard').textContent = '下書きを破棄'
  }
  const draftKey = (/** @type {Day} */ d) => `nippo:draft:${d.date}`
  const trim = (/** @type {string} */ s) => s.replace(/\s+$/, '')

  // 書きかけは入力のたびに残す。スマホではアプリを切り替えただけで消えることがある
  // どの中身に書き足したものか分かるよう、開いたときの rev も一緒に置く
  const saveDraft = () => {
    if (!day || choosing) return
    if (trim(text.value) === trim(day.text)) drafts.del(draftKey(day))
    else drafts.set(draftKey(day), JSON.stringify({ text: text.value, rev: day.rev }))
  }
  /** 前の形（文章だけ）の下書きは rev が分からないので null
   * @param {Day} d @returns {{ text: string, rev: string | null } | null} */
  const readDraft = (d) => {
    const raw = drafts.get(draftKey(d))
    if (raw === null) return null
    try {
      const v = JSON.parse(raw)
      if (typeof v?.text === 'string' && typeof v.rev === 'string') return { text: v.text, rev: v.rev }
    } catch {}
    return { text: raw, rev: null }
  }
  const toEnd = () => {
    text.focus()
    text.setSelectionRange(text.value.length, text.value.length)
    text.scrollTop = text.scrollHeight
  }

  /** @param {string} [date] 省くと今日 */
  async function open(date) {
    if (dlg.open) return
    day = null
    leaveTo = ''
    choosing = false
    disarm()
    text.value = ''
    $('date').textContent = date || ''
    $('draft').hidden = $('discard').hidden = $('delete').hidden = true
    note('読んでいる…')
    dlg.showModal()
    setBusy(true)
    try {
      /** @type {Day} */
      const got = await api('day' + (date ? `?date=${date}` : ''))
      day = got
      $('date').textContent = day.date
      text.value = day.text
      $('delete').hidden = !day.exists
      const draft = readDraft(day)
      if (!draft || trim(draft.text) === trim(day.text)) {
        drafts.del(draftKey(day))
        note('')
      } else {
        // 書き足した元が今の中身と同じなら続きから。違うか分からなければ、選ぶまで待つ
        choosing = draft.rev !== day.rev
        if (!choosing) text.value = draft.text
        $('draft').hidden = !choosing
        $('discard').hidden = false
        note(choosing ? '今の内容と元が違うかもしれない下書きがある。使うか破棄するかを選ぶと書ける' : '保存していない下書きから続ける', choosing)
      }
      setBusy(false)
      toEnd()
    } catch (e) {
      // 読めていないまま保存できると、中身を空で上書きしうる。閉じることだけできるようにしておく
      note(asError(e).message, true)
    }
  }

  /* ---------------- 保存・削除 ---------------- */

  const leave = () => {
    if (!leaveTo) return
    if (leaveTo === location.pathname) location.reload()
    else location.assign(leaveTo)
  }

  // 済んだときに開いているのが別の日でも取り違えないよう、始めたときの日を渡す。
  // 待つ間は閉じられないようにしているが、Esc を続けて押すとブラウザが閉じることがある。
  // 開き直すと day は別のオブジェクトになるので、day !== d なら画面には触らない
  /** @param {string} label @param {(d: Day) => Promise<void>} action */
  async function run(label, action) {
    if (busy || choosing || !day) return
    const d = day
    setBusy(true)
    note(label)
    try {
      await action(d)
    } catch (e) {
      // 409: 入力は画面に残す。同じ rev では何度押しても通らない
      if (day !== d) return
      const { status, message } = asError(e)
      note(status === 409 ? `${message}。この文章を写してから、閉じて開き直す` : message, true)
    } finally {
      if (day === d) setBusy(false)
    }
  }
  // 保存のときに整えられた本文を入力欄に戻す。整えるのは行末を削るか行ごと消すかだけ（lib/format.ts）なので、
  // 前から行を対応づけて、カーソルを同じ行の同じ桁に置く。消えた行にあれば、次に残った行の頭に置く
  /** @param {string} sent @param {string} saved */
  function showSaved(sent, saved) {
    const lines = saved.split('\n')
    const map = (/** @type {number} */ pos) => {
      let row = 0
      let start = 0
      for (const line of sent.split('\n')) {
        const left = lines[row]
        const kept = left !== undefined && line.startsWith(left) && !line.slice(left.length).trim()
        if (pos <= line.length) return start + (kept ? Math.min(pos, left.length) : 0)
        pos -= line.length + 1
        if (kept) { start += left.length + 1; row++ }
      }
      return saved.length
    }
    const { selectionStart, selectionEnd, selectionDirection, scrollTop } = text
    text.value = saved
    text.setSelectionRange(map(selectionStart), map(selectionEnd), selectionDirection)
    text.scrollTop = scrollTop
  }
  const save = () => run('保存している…', async (d) => {
    if (d.exists && trim(text.value) === trim(d.text)) { note('変わっていない'); return }
    const sent = text.value
    /** @type {Day & { warning?: string }} */
    const got = await api('day', send('POST', { date: d.date, rev: d.rev, text: sent }))
    if (day !== d) {
      if (readDraft(d)?.text === sent) drafts.del(draftKey(d))
      session.set(PENDING, got.warning || `${d.date} を保存した`)
      return
    }
    Object.assign(d, { rev: got.rev, text: got.text, exists: got.exists }) // 差し替えると、上の day !== d で見分けられなくなる
    disarm()
    $('discard').hidden = true
    if (text.value === sent) {
      drafts.del(draftKey(d))
      // 末尾に改行が付いただけなら、書いている途中の入力欄には触らない
      if (sent !== got.text && sent + '\n' !== got.text) showSaved(sent, got.text)
    } else saveDraft() // 待つ間に書き足した分は残し、下書きにもする
    $('delete').hidden = false
    const msg = got.warning || `${d.date} を保存した`
    session.set(PENDING, msg)
    note(got.warning || '保存した', Boolean(got.warning))
    // 書いた日がこのページに出ている（ホームなら最新になる、一覧ならその中にある）なら読み直す
    const stay = atHome ? d.date >= hereDay : dayPage(d.date).startsWith(location.pathname)
    leaveTo = stay ? location.pathname : dayPage(d.date)
    text.focus()
  })
  // 消した日のページは無くなる。その月へ上がり、月ごと無くなっていたらさらに上へ
  /** @param {string} date */
  async function afterDelete(date) {
    const [y, m] = date.split('-')
    const up = [`/${y}/${m}/`, `/${y}/`, '/']
    const here = location.pathname
    /** @type {unknown} */
    const list = await fetch('/days.json').then((r) => r.json()).catch(() => null)
    const has = (/** @type {string} */ p) => p === '/' || !Array.isArray(list) || list.some((iso) => dayPage(String(iso)).startsWith(p))
    return [here === dayPage(date) ? up[0] : here, ...up].find(has) ?? '/'
  }
  const remove = () => {
    if (busy || !day) return
    if (!armed) {
      disarm()
      armed = true
      $('delete').textContent = 'もう一度押すと削除'
      return
    }
    run('削除している…', async (d) => {
      await api('day', send('DELETE', { date: d.date, rev: d.rev }))
      drafts.del(draftKey(d))
      session.set(PENDING, `${d.date} を削除した`)
      const to = await afterDelete(d.date)
      if (day !== d) return
      leaveTo = to
      dlg.close()
    })
  }

  /* ---------------- 写真 ---------------- */

  /** @param {string} s */
  function insertBlock(s) {
    const before = text.value.slice(0, text.selectionEnd).replace(/\n+$/, '')
    const after = text.value.slice(text.selectionEnd).replace(/^\n+/, '')
    const head = (before ? before + '\n\n' : '') + s + '\n'
    text.value = head + (after ? '\n' + after : '')
    text.setSelectionRange(head.length, head.length)
    saveDraft()
  }
  const images = (/** @type {Iterable<File | null>} */ files) => [...files].filter((f) => f !== null).filter((f) => /^image\/(jpeg|png)$/.test(f.type))
  const upload = (/** @type {File[]} */ files) => files.length && run('写真を置いている…', async (d) => {
    try {
      for (const file of files) {
        const { ref } = await api(`image?date=${d.date}`, { method: 'POST', headers: { 'Content-Type': file.type }, body: file })
        if (day !== d) return // 別の日の本文には入れない
        insertBlock(`![](${ref})`)
      }
    } finally {
      $('file').value = ''
    }
    note('')
    text.focus()
  })
  $('photo').addEventListener('click', () => $('file').click())
  $('file').addEventListener('change', () => upload(images($('file').files ?? [])))
  text.addEventListener('paste', (e) => {
    const files = images([...e.clipboardData?.items ?? []].map((i) => i.getAsFile()))
    if (files.length) { e.preventDefault(); upload(files) }
  })
  text.addEventListener('dragover', (e) => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault() })
  text.addEventListener('drop', (e) => {
    const files = images(e.dataTransfer?.files ?? [])
    if (files.length) { e.preventDefault(); upload(files) }
  })

  /* ---------------- 操作 ---------------- */

  document.querySelector('.edit-new')?.addEventListener('click', () => open())
  document.querySelector('.edit-this')?.addEventListener('click', () => open(hereDay))
  $('close').addEventListener('click', () => dlg.close())
  $('save').addEventListener('click', save)
  $('delete').addEventListener('click', remove)
  $('draft').addEventListener('click', () => {
    if (busy || !day) return
    // 置いてある下書きは、書き足すまで元の rev のまま。見ただけで閉じたら、次もまた選べる
    text.value = readDraft(day)?.text ?? text.value
    choosing = false
    $('draft').hidden = true
    disarm()
    setBusy(false)
    note('下書きに替えた。保存すると、今の内容と入れ替わる')
    toEnd()
  })
  // 破棄した文章は戻せないので、削除と同じく二度押す
  $('discard').addEventListener('click', () => {
    if (busy || !day) return
    if (!discardArmed) {
      disarm()
      discardArmed = true
      $('discard').textContent = 'もう一度押すと破棄'
      return
    }
    drafts.del(draftKey(day))
    text.value = day.text
    choosing = false
    $('draft').hidden = $('discard').hidden = true
    disarm()
    setBusy(false)
    note('下書きを破棄した')
    toEnd()
  })
  text.addEventListener('input', () => { saveDraft(); disarm() })
  // Enter で箇条書き・番号・引用を続け、Tab で字下げする。どう替えるかは edit-keys.js が決める
  text.addEventListener('keydown', (e) => {
    // 変換中は触らない。Safari は変換を確定する Enter で isComposing が false になり、229 だけが手がかり
    if (e.isComposing || e.keyCode === 229) return
    // 書けない間の Tab は、ボタンへ移るふつうの Tab のままにする
    if (text.readOnly || e.metaKey || e.ctrlKey || e.altKey) return
    const { value, selectionStart: start, selectionEnd: end } = text
    if (e.key === 'Tab') {
      e.preventDefault()
      replace(tab(value, start, end, e.shiftKey))
    } else if (e.key === 'Enter' && !e.shiftKey) {
      const edit = enter(value, start, end)
      if (edit) e.preventDefault()
      replace(edit)
    }
  })
  /** @param {import('./edit-keys.js').Edit | null} edit */
  function replace(edit) {
    // 何も選ばずに delete を呼ぶと、手前の一文字が消える
    if (!edit || (edit.from === edit.to && !edit.insert)) return
    text.setSelectionRange(edit.from, edit.to)
    // execCommand は非推奨だが、⌘Z で戻せる形で書き換えられるのはこれだけ。効かなければ setRangeText で替える
    if (!document.execCommand(edit.insert ? 'insertText' : 'delete', false, edit.insert)) {
      text.setRangeText(edit.insert, edit.from, edit.to, 'end')
      text.dispatchEvent(new Event('input', { bubbles: true }))
    }
    text.setSelectionRange(edit.start, edit.end)
  }
  dlg.addEventListener('cancel', (e) => { if (busy && day) e.preventDefault() })
  dlg.addEventListener('close', () => { setBusy(false); leave() })
  dlg.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && !e.altKey && (e.key === 'Enter' || e.key.toLowerCase() === 's')) {
      e.preventDefault()
      save()
    }
    if (e.target !== text) e.stopPropagation() // 後ろの検索（/）や日付（d）を開かせない
  })
  // 暦（assets/jump.js）は空の日を押せない span で描く。手元では、描かれるたびに押せる button に替える
  const jump = /** @type {HTMLDialogElement | null} */ (document.querySelector('dialog.jump'))
  const grid = jump?.querySelector('.jump-grid')
  if (jump && grid) {
    new MutationObserver(() => {
      for (const s of grid.querySelectorAll('span.d[data-date]')) {
        const b = document.createElement('button')
        b.type = 'button'
        b.className = 'd'
        b.dataset.date = s.getAttribute('data-date') ?? ''
        b.title = 'この日を書く'
        b.textContent = s.textContent
        s.replaceWith(b)
      }
    }).observe(grid, { childList: true })
    jump.addEventListener('click', (e) => {
      const b = /** @type {HTMLElement} */ (e.target).closest('button.d[data-date]')
      if (!(b instanceof HTMLElement) || !b.dataset.date) return
      jump.close()
      open(b.dataset.date)
    })
  }
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'n' || e.metaKey || e.ctrlKey || e.altKey || document.querySelector('dialog[open]')) return
    const t = /** @type {HTMLElement} */ (e.target)
    if (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return
    e.preventDefault()
    open()
  })

  // iOS ではキーボードが出ても固定した要素は動かない。見えている範囲に高さを合わせる
  const view = window.visualViewport
  if (view) {
    const fit = () => {
      dlg.style.setProperty('--h', `${Math.round(view.height)}px`)
      dlg.style.setProperty('--y', `${Math.round(view.offsetTop)}px`)
    }
    view.addEventListener('resize', fit)
    view.addEventListener('scroll', fit)
    fit()
  }
})()
