// 確認サーバが、手元から開いた HTML にだけ差し込む入力欄。site/ には入らない。
//   「＋」    今日の日報を全文で開く（まだ無ければ空）。n でも開く
//   「編集」  日ページで、その日の日報を開く
(() => {
  if (!window.fetch || !('showModal' in HTMLDialogElement.prototype)) return

  const hereDay = location.pathname.match(/^\/(\d{4})\/(\d{2})\/(\d{2})\/$/)?.slice(1).join('-') || ''

  async function api(path, opts) {
    const res = await fetch('/_write/' + path, opts)
    const body = await res.json().catch(() => ({}))
    if (!res.ok) throw Object.assign(new Error(body.error || `${res.status} ${res.statusText}`), { status: res.status })
    return body
  }
  const send = (method, data) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) })
  const box = (s) => ({
    get: (k) => { try { return s().getItem(k) } catch { return null } },
    set: (k, v) => { try { s().setItem(k, v) } catch {} },
    del: (k) => { try { s().removeItem(k) } catch {} },
  })
  const drafts = box(() => localStorage)
  const session = box(() => sessionStorage)

  /* ---------------- 要素 ---------------- */

  const ui = document.createElement('div')
  ui.className = 'edit-ui'
  ui.innerHTML = `
    <div class="edit-bar">
      <span class="edit-toast" role="status" hidden><span class="edit-msg"></span> <button type="button" class="edit-sync">同期</button> <button type="button" class="edit-hide" aria-label="閉じる">×</button></span>
      ${hereDay ? '<button type="button" class="edit-this">編集</button>' : ''}
      <button type="button" class="edit-new" aria-label="今日の日報を書く">＋</button>
    </div>
    <dialog class="edit" aria-label="日報を書く">
      <div class="edit-head"><strong class="edit-date"></strong><span class="edit-note" aria-live="polite"></span></div>
      <textarea class="edit-text" aria-label="本文" autocapitalize="off" spellcheck="false"></textarea>
      <div class="edit-foot">
        <button type="button" class="edit-close">閉じる</button>
        <button type="button" class="edit-photo">写真</button>
        <button type="button" class="edit-draft" hidden>下書きを使う</button>
        <button type="button" class="edit-delete" hidden>削除</button>
        <button type="button" class="edit-save">保存</button>
      </div>
      <input type="file" class="edit-file" accept="image/jpeg,image/png" multiple hidden>
    </dialog>`
  document.body.append(ui)
  const $ = (name) => ui.querySelector('.edit-' + name)
  const dlg = ui.querySelector('dialog')
  const text = $('text')

  /* ---------------- 同期 ---------------- */

  // 保存しても自動では公開しない。読み直したあとも、同期するか閉じるまで出しておく
  const PENDING = 'nippo:pending'
  const toast = (msg, { sync = true, bad = false } = {}) => {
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
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
      for (let rest = ''; ;) {
        const { value, done } = await reader.read()
        if (done) break
        const lines = (rest + value).split('\n')
        rest = lines.pop()
        for (const line of lines) {
          if (line.startsWith('--- ')) ok = line === '--- ok'
          else if (line.trim()) toast(last = line)
        }
      }
      if (!ok) throw new Error(last || '理由が返ってこなかった')
      session.del(PENDING)
      toast('同期した', { sync: false })
    } catch (e) {
      toast(`同期に失敗した: ${e.message}`, { bad: true })
    } finally {
      $('sync').disabled = false
    }
  }
  $('sync').addEventListener('click', sync)
  $('hide').addEventListener('click', () => { session.del(PENDING); $('toast').hidden = true })
  if (session.get(PENDING)) toast(session.get(PENDING))

  /* ---------------- 開く ---------------- */

  let day = null // 開いている日 { date, rev, text, exists }
  let busy = false
  let armed = false

  const note = (msg, bad = false) => {
    $('note').textContent = msg
    $('note').classList.toggle('is-bad', bad)
  }
  const setBusy = (on) => {
    busy = on
    for (const n of ['save', 'delete', 'photo', 'draft']) $(n).disabled = on
    text.readOnly = on
  }
  const disarm = () => { armed = false; $('delete').textContent = '削除' }
  const draftKey = () => `nippo:draft:${day.date}`
  const trim = (s) => s.replace(/\s+$/, '')

  // 書きかけは入力のたびに残す。スマホではアプリを切り替えただけで消えることがある
  const saveDraft = () => {
    if (!day) return
    if (trim(text.value) === trim(day.text)) drafts.del(draftKey())
    else drafts.set(draftKey(), text.value)
  }

  async function open(date) {
    if (dlg.open) return
    day = null
    disarm()
    text.value = ''
    $('date').textContent = date || ''
    $('draft').hidden = $('delete').hidden = true
    note('読んでいる…')
    dlg.showModal()
    setBusy(true)
    try {
      day = await api('day' + (date ? `?date=${date}` : ''))
      $('date').textContent = day.date
      text.value = day.text
      $('delete').hidden = !day.exists
      const draft = drafts.get(draftKey())
      const differs = draft !== null && trim(draft) !== trim(day.text)
      if (differs && !day.exists) text.value = draft // まだ何もない日なら、迷わず続きから
      $('draft').hidden = !(differs && day.exists)
      note(differs && day.exists ? '保存していない下書きがある' : '')
      setBusy(false)
      text.focus()
      text.setSelectionRange(text.value.length, text.value.length)
      text.scrollTop = text.scrollHeight
    } catch (e) {
      // 読めていないまま保存できると、中身を空で上書きしうる。閉じることだけできるようにしておく
      note(e.message, true)
    }
  }

  /* ---------------- 保存・削除 ---------------- */

  const done = (msg, to) => {
    drafts.del(draftKey())
    session.set(PENDING, msg)
    dlg.close()
    // 一覧からの保存は一覧のまま、日ページではその日へ
    if (to && to !== location.pathname) location.assign(to)
    else location.reload()
  }

  async function run(label, action) {
    if (busy || !day) return
    setBusy(true)
    note(label)
    try {
      await action()
    } catch (e) {
      setBusy(false)
      // 409: 入力は画面に残す。同じ rev では何度押しても通らない
      note(e.status === 409 ? `${e.message}。この文章を写してから、閉じて開き直す` : e.message, true)
    }
  }
  const save = () => run('保存している…', async () => {
    const { warning } = await api('day', send('POST', { date: day.date, rev: day.rev, text: text.value }))
    done(warning || `${day.date} を保存した`, hereDay && `/${day.date.replaceAll('-', '/')}/`)
  })
  const remove = () => {
    if (busy || !day) return
    if (!armed) {
      armed = true
      $('delete').textContent = 'もう一度押すと削除'
      return
    }
    run('削除している…', async () => {
      await api('day', send('DELETE', { date: day.date, rev: day.rev }))
      done(`${day.date} を削除した`, '/')
    })
  }

  /* ---------------- 写真 ---------------- */

  function insertBlock(s) {
    const before = text.value.slice(0, text.selectionEnd).replace(/\n+$/, '')
    const after = text.value.slice(text.selectionEnd).replace(/^\n+/, '')
    const head = (before ? before + '\n\n' : '') + s + '\n'
    text.value = head + (after ? '\n' + after : '')
    text.setSelectionRange(head.length, head.length)
    saveDraft()
  }
  const images = (files) => [...files].filter((f) => f && /^image\/(jpeg|png)$/.test(f.type))
  const upload = (files) => files.length && run('写真を置いている…', async () => {
    try {
      for (const file of files) {
        const { ref } = await api('image', { method: 'POST', headers: { 'Content-Type': file.type }, body: file })
        insertBlock(`![](${ref})`)
      }
    } finally {
      $('file').value = ''
    }
    setBusy(false)
    note('')
    text.focus()
  })
  $('photo').addEventListener('click', () => $('file').click())
  $('file').addEventListener('change', () => upload(images($('file').files)))
  text.addEventListener('paste', (e) => {
    const files = images([...e.clipboardData.items].map((i) => i.getAsFile()))
    if (files.length) { e.preventDefault(); upload(files) }
  })
  text.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault() })
  text.addEventListener('drop', (e) => {
    const files = images(e.dataTransfer.files)
    if (files.length) { e.preventDefault(); upload(files) }
  })

  /* ---------------- 操作 ---------------- */

  $('new').addEventListener('click', () => open())
  ui.querySelector('.edit-this')?.addEventListener('click', () => open(hereDay))
  $('close').addEventListener('click', () => dlg.close())
  $('save').addEventListener('click', save)
  $('delete').addEventListener('click', remove)
  $('draft').addEventListener('click', () => {
    text.value = drafts.get(draftKey()) ?? text.value
    $('draft').hidden = true
    note('下書きに替えた。保存すると、今の内容と入れ替わる')
    text.focus()
  })
  text.addEventListener('input', () => { saveDraft(); disarm() })
  dlg.addEventListener('cancel', (e) => { if (busy && day) e.preventDefault() })
  dlg.addEventListener('close', () => setBusy(false))
  dlg.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && !e.altKey && (e.key === 'Enter' || e.key.toLowerCase() === 's')) {
      e.preventDefault()
      save()
    }
    if (e.target !== text) e.stopPropagation() // 後ろの検索（/）や日付（d）を開かせない
  })
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'n' || e.metaKey || e.ctrlKey || e.altKey || document.querySelector('dialog[open]')) return
    if (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return
    e.preventDefault()
    open()
  })

  // iOS ではキーボードが出ても固定した要素は動かない。見えている範囲に高さを合わせる
  const fit = () => {
    dlg.style.setProperty('--h', `${Math.round(visualViewport.height)}px`)
    dlg.style.setProperty('--y', `${Math.round(visualViewport.offsetTop)}px`)
  }
  if (window.visualViewport) {
    visualViewport.addEventListener('resize', fit)
    visualViewport.addEventListener('scroll', fit)
    fit()
  }
})()
