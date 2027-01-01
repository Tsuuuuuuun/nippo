// 書く画面（scripts/edit.js）の下書きの扱い。ブラウザは使わず、触る要素だけを真似て動かす。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { setImmediate as tick } from 'node:timers/promises'
import vm from 'node:vm'
import { enter, tab } from '../scripts/edit-keys.js'

// vm の script では import を読めないので、その行を外して、読み込むものは外から渡す
const code = readFileSync(new URL('../scripts/edit.js', import.meta.url), 'utf8').replace(/^import .*$/m, '')
const DATE = '2026-01-01'
const KEY = `nippo:draft:${DATE}`
const saved = (text: string, rev: string) => ({ date: DATE, exists: true, text, rev })
const empty = { date: DATE, exists: false, text: '', rev: '' }

class El extends EventTarget {
  hidden = false
  disabled = false
  readOnly = false
  open = false
  value = ''
  textContent = ''
  dateTime = DATE
  style = { setProperty() {} }
  classList = { toggle() {} }
  setAttribute() {}
  insertAdjacentHTML() {}
  append() {}
  prepend() {}
  appendChild(e: El) { return e }
  focus() {}
  setSelectionRange() {}
  showModal() { this.open = true }
  close() { this.open = false; this.dispatchEvent(new Event('close')) }
}

/** 「この日を書く」を押して、読み終えたところまで進める。posted を渡すと、保存の返事はそれまで返らない */
async function edit(day: typeof empty, draft?: string, posted?: Promise<void>) {
  const store = new Map(draft === undefined ? [] : [[KEY, draft]])
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) }
  const els = new Map<string, El>()
  const $ = (name: string) => els.get(name) ?? els.set(name, new El()).get(name)!
  const calls: { method: string, rev: string, text?: string }[] = []
  const window = {
    fetch: async (_url: string, opts?: { method: string, body: string }) => {
      if (opts) calls.push({ method: opts.method, ...JSON.parse(opts.body) })
      if (opts?.method === 'POST') await posted
      return { ok: true, json: async () => opts?.method === 'POST' ? saved(JSON.parse(opts.body).text + '\n', 'r9') : { ...day } }
    },
  }
  vm.runInNewContext(code, {
    window, fetch: window.fetch, enter, tab,
    HTMLDialogElement: class { showModal() {} },
    MutationObserver: class {},
    location: { pathname: '/', reload() {}, assign() {} },
    localStorage: storage,
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    document: Object.assign(new EventTarget(), {
      body: new El(),
      createElement: () => Object.assign(new El(), { querySelector: () => $('dialog') }),
      querySelector: (q: string) => q.startsWith('.edit-') ? $(q.slice(6)) : q.startsWith('main.day') ? $('time') : null,
    }),
  })
  const click = async (name: string) => {
    if (!$(name).disabled) $(name).dispatchEvent(new Event('click'))
    await tick()
  }
  const type = (s: string) => { $('text').value = s; $('text').dispatchEvent(new Event('input')) }
  await click('this')
  return { $, click, type, calls, draft: () => store.get(KEY) }
}

test('下書き：元の rev と一緒に残し、変わっていなければ開いたときに戻す', async () => {
  const a = await edit(saved('元\n', 'r1'))
  a.type('元\n足した')
  assert.deepEqual(JSON.parse(a.draft()!), { text: '元\n足した', rev: 'r1' })
  const b = await edit(saved('元\n', 'r1'), a.draft())
  assert.equal(b.$('text').value, '元\n足した')
  assert.deepEqual([b.$('text').readOnly, b.$('draft').hidden, b.$('discard').hidden], [false, true, false])
  assert.match(b.$('note').textContent, /下書き/)
  await b.click('save')
  assert.deepEqual(b.calls, [{ method: 'POST', date: DATE, rev: 'r1', text: '元\n足した' }])
  assert.deepEqual([b.draft(), b.$('discard').hidden], [undefined, true])
})

test('下書き：元が変わった・分からないときは、選ぶまで書けず、下書きも変わらない', async () => {
  const drafts = [JSON.stringify({ text: '書きかけ', rev: 'r1' }), '書きかけ', '{"text":"rev がない"}', '123']
  for (const day of [saved('今\n', 'r2'), empty]) {
    for (const draft of drafts) {
      const e = await edit(day, draft)
      assert.equal(e.$('text').value, day.text)
      assert.deepEqual([e.$('text').readOnly, e.$('save').disabled, e.$('photo').disabled, e.$('delete').disabled], [true, true, true, true])
      assert.deepEqual([e.$('draft').hidden, e.$('discard').hidden], [false, false])
      e.type('うっかり')
      assert.equal(e.draft(), draft)
      // 保存のキーも効かない
      e.$('dialog').dispatchEvent(Object.assign(new Event('keydown'), { metaKey: true, key: 's' }))
      await tick()
      assert.deepEqual(e.calls, [])
    }
  }
})

test('下書き：使うと入力欄に入り、書き足すまで元の rev のまま残る', async () => {
  const draft = JSON.stringify({ text: '書きかけ', rev: 'r1' })
  const e = await edit(saved('今\n', 'r2'), draft)
  await e.click('draft')
  assert.deepEqual([e.$('text').value, e.$('text').readOnly, e.$('save').disabled, e.draft()], ['書きかけ', false, false, draft])
  e.type('書きかけの続き')
  assert.deepEqual(JSON.parse(e.draft()!), { text: '書きかけの続き', rev: 'r2' })
})

test('下書き：破棄は二度押しで、今の内容に戻る', async () => {
  for (const rev of ['r1', 'r2']) {
    const e = await edit(saved('今\n', 'r2'), JSON.stringify({ text: '書きかけ', rev }))
    await e.click('discard')
    assert.ok(e.draft())
    await e.click('discard')
    assert.deepEqual([e.draft(), e.$('text').value, e.$('text').readOnly, e.$('discard').hidden], [undefined, '今\n', false, true])
  }
})

test('下書き：まだ無い日は続きから。削除すると消える', async () => {
  const e = await edit(empty, JSON.stringify({ text: '新しい日', rev: '' }))
  assert.deepEqual([e.$('text').value, e.$('text').readOnly], ['新しい日', false])
  const d = await edit(saved('今\n', 'r2'), JSON.stringify({ text: '書きかけ', rev: 'r2' }))
  await d.click('delete')
  await d.click('delete')
  assert.deepEqual([d.calls[0].method, d.draft()], ['DELETE', undefined])
})

test('下書き：保存を待つ間に閉じて開き直しても、保存した分の下書きは残らず、書き足した分は残る', async () => {
  for (const more of ['', 'さらに']) {
    const { promise, resolve } = Promise.withResolvers<void>()
    const e = await edit(saved('元\n', 'r1'), undefined, promise)
    e.type('元\n足した')
    await e.click('save')
    assert.equal(e.$('close').disabled, true)
    e.$('dialog').close() // Esc を続けて押すと、ブラウザが閉じることがある
    await e.click('this')
    if (more) e.type('元\n足した' + more)
    resolve()
    await tick()
    assert.equal(e.$('text').value, '元\n足した' + more)
    assert.equal(e.draft(), more ? JSON.stringify({ text: '元\n足したさらに', rev: 'r1' }) : undefined)
  }
})
