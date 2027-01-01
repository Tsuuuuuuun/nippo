// 書く画面の Enter と Tab。文字列と選択範囲を受け取り、どこを何に替えるかだけを返す。
// 画面には触らないので、test/edit-keys.test.ts からそのまま呼べる。
//
//   Enter  箇条書き・番号・引用を次の行に続ける。中身が空の行なら、記号を消して一段戻す
//   Tab    行を、すぐ上の項目の子になる幅だけ下げる。Shift+Tab は親の位置まで戻す
//
// 字下げの幅は、上の項目の記号の幅で決まる（「- 」は 2、「1. 」は 3、「10. 」は 4）。
// CommonMark では、これより浅いと入れ子にならず、別のリストになる。上に項目が無ければ 2。

/** @typedef {{ from: number, to: number, insert: string, start: number, end: number }} Edit from〜to を insert に替え、start〜end を選ぶ */
/** @typedef {ReturnType<typeof read>} Line */

const STEP = 2
const OUTSIDE = 0, FENCE = 1, INSIDE = 2
const HR = /^([-*_])[ \t]*(?:\1[ \t]*){2,}$/

/** 空白の幅。タブは 4 の倍数まで進む @param {string} ws */
const width = (ws) => [...ws].reduce((n, c) => c === '\t' ? n + 4 - n % 4 : n + 1, 0)

/** 一行を、引用の記号・字下げ・項目の記号・中身に分ける @param {string} line @param {number} [max] 引用を何段まで読むか */
function read(line, max = Infinity) {
  let quote = ''
  let depth = 0
  for (let m; depth < max && (m = /^[ \t]*> ?/.exec(line.slice(quote.length))); depth++) quote += m[0]
  const rest = line.slice(quote.length)
  const ws = /^[ \t]*/.exec(rest)?.[0] ?? ''
  const item = HR.test(rest.trim()) ? null : /^([-*+]|\d{1,9}[.)])([ \t]+)(\[[ xX]\](?:[ \t]+|$))?/.exec(rest.slice(ws.length))
  const [all = '', marker = '', pad = '', task = ''] = item ?? []
  const indent = width(ws)
  return {
    quote, depth, ws, indent, marker, pad, task,
    /** 子の行が始まる位置。記号のあとの空白が 5 つ以上なら、1 つ分だけが記号に付く */
    inner: indent + marker.length + (width(pad) > 4 ? 1 : width(pad)),
    /** 記号の終わり */
    head: quote.length + ws.length + all.length,
    body: rest.slice(ws.length + all.length).trim(),
  }
}

/** 各行がコードブロックの外か、始まりの行か、中（終わりの行を含む）か @param {string[]} lines */
function fences(lines) {
  /** @type {number[]} */
  const kinds = []
  let open = ''
  let depth = 0
  for (const [i, line] of lines.entries()) {
    const l = read(line, open ? depth : Infinity)
    if (open && l.depth === depth) { // 引用が終われば、その中のコードブロックも終わる
      const close = /^[ \t]*(`{3,}|~{3,})[ \t]*$/.exec(line.slice(l.quote.length))?.[1]
      if (close?.startsWith(open)) open = ''
      kinds.push(INSIDE)
      continue
    }
    const now = read(line)
    open = /^[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)*(`{3,}(?!.*`)|~{3,})/.exec(line.slice(now.quote.length))?.[1] ?? ''
    // 4 つ以上の字下げは、それだけ深い項目の中でなければ記号と読まれない
    if (open && now.indent >= 4) {
      const parent = above(lines, kinds, i, now.indent, now.depth, now.indent)
      if (now.indent - (parent?.inner ?? 0) >= 4) open = ''
    }
    depth = now.depth
    kinds.push(open ? FENCE : OUTSIDE)
  }
  return kinds
}

/**
 * n 行目より上で、字下げが indent 以下のいちばん近い項目。リストが切れていれば null
 * @param {string[]} lines @param {number[]} kinds @param {number} n @param {number} indent @param {number} depth
 * @param {number} [limit] 子の位置（inner）がこれより深い項目は飛ばす
 */
function above(lines, kinds, n, indent, depth, limit = Infinity) {
  for (let i = n - 1; i >= 0; i--) {
    if (kinds[i] === INSIDE) continue
    const l = read(lines[i], depth)
    if (l.depth < depth) return null
    if (!l.marker && !l.body) continue
    if (l.indent > indent) continue
    if (l.marker) {
      if (l.inner <= limit) return l
      continue
    }
    // 項目の文章の続きは読み飛ばす。見出し・罫線・引用や、空行・コードブロックのあとの段落は続きではなく、
    // それを子に持てる深さの項目だけがまだ切れていない
    const fresh = i > 0 && (kinds[i - 1] === INSIDE || !lines[i - 1].slice(read(lines[i - 1], depth).quote.length).trim())
    if (kinds[i] === FENCE || /^(?:#{1,6}(?:[ \t]|$)|>)/.test(l.body) || HR.test(l.body) || fresh) limit = Math.min(limit, l.indent)
  }
  return null
}

const ordered = (/** @type {Line} */ l) => /^\d/.test(l.marker)
const numbered = (/** @type {Line} */ l, /** @type {number} */ n) => n + l.marker.slice(-1)
/** 次の項目の記号 @param {Line} l */
const next = (l) => (ordered(l) ? numbered(l, parseInt(l.marker, 10) + 1) : l.marker) + l.pad + (l.task && '[ ] ')
const lineAt = (/** @type {string} */ value, /** @type {number} */ at) => value.slice(0, at).split('\n').length - 1
const lineStart = (/** @type {string} */ value, /** @type {number} */ at) => value.slice(0, at).lastIndexOf('\n') + 1

/** ふつうの改行でよければ null @param {string} value @param {number} start @param {number} end @returns {Edit | null} */
export function enter(value, start, end) {
  if (value.slice(start, end).includes('\n')) return null
  const lines = value.split('\n')
  const kinds = fences(lines)
  const n = lineAt(value, start)
  const from = lineStart(value, start)
  const l = read(lines[n])
  if (kinds[n] !== OUTSIDE || !(l.marker || l.quote) || start - from < l.head) return null

  if (l.body) {
    const insert = '\n' + l.quote + (l.marker && l.ws + next(l))
    return { from: start, to: end, insert, start: start + insert.length, end: start + insert.length }
  }
  // 中身が空。入れ子なら親の次の項目に、いちばん外なら記号のない行にする
  let insert = l.quote
  if (l.marker) {
    const parent = above(lines, kinds, n, l.indent - 1, l.depth)
    if (parent) insert += parent.ws + next(parent)
  } else {
    insert = l.quote.replace(/>[ \t]*$/, '').trimEnd()
    if (insert) insert += ' '
  }
  return { from, to: from + lines[n].length, insert, start: from + insert.length, end: from + insert.length }
}

/**
 * 字下げと番号が変わった行で、col にあった文字の新しい位置
 * @param {string} quote 変わらない引用の記号 @param {string} before @param {string} after @param {number} col
 */
function moveCol(quote, before, after, col) {
  const q = quote.length
  if (col < q) return col
  const space = (/** @type {string} */ s) => q + (/^[ \t]*/.exec(s.slice(q))?.[0].length ?? 0)
  if (col <= space(before)) return Math.max(q, col + space(after) - space(before))
  // 番号の桁数が変わっても、記号より前には出さない
  return Math.max(space(after), col + after.length - before.length)
}

/** 変わらなければ null @param {string} value @param {number} start @param {number} end @param {boolean} back Shift+Tab か @returns {Edit | null} */
export function tab(value, start, end, back) {
  const lines = value.split('\n')
  const kinds = fences(lines)
  const first = lineAt(value, start)
  // 行の頭で終わる選択に、その行は含めない
  const last = Math.max(first, lineAt(value, end) - (end > start && value[end - 1] === '\n' ? 1 : 0))
  const picked = lines.slice(first, last + 1)
  // 幅は、選んだうちの最初の行で決めて全部の行に使う。中の入れ子が崩れない
  const at = first + Math.max(0, picked.findIndex((s) => read(s).marker || read(s).body))
  const code = kinds[at] === INSIDE
  if (code && !back && start === end) {
    return { from: start, to: end, insert: ' '.repeat(STEP), start: start + STEP, end: start + STEP }
  }

  // 引用の中の項目とコードは記号のうしろで、ただの引用は行ごと動かす。
  // コードの中身の > は引用ではないので、段数は始まりの行から取る
  const own = read(lines[code ? kinds.lastIndexOf(FENCE, at) : at])
  const depth = code || own.marker ? own.depth : 0
  const base = read(lines[at], depth)
  const near = code ? null : above(lines, kinds, at, back ? base.indent - 1 : base.indent, depth)
  let by = STEP
  if (near && back) by = Math.min(near.inner - near.indent, base.indent - (base.indent > near.inner ? near.inner : near.indent))
  else if (near && near.inner > base.indent) by = near.inner - base.indent
  // 先頭の行が戻れる分だけにする。あとの行だけ戻ると入れ子が潰れる
  else if (back && !code) by = Math.min(STEP, base.indent)
  if (!by) return null

  const moved = picked.map((line) => {
    const { quote } = read(line, depth)
    const rest = line.slice(quote.length)
    if (!rest.trim() && first !== last) return line
    return quote + (back ? rest.replace(new RegExp(`^(?:\\t| {1,${by}})`), '') : ' '.repeat(by) + rest)
  })
  // 1 以外から始まる番号は、上の項目の文章の続きと読まれて入れ子にならない。移った先で振り直す
  if (!code && ordered(base)) {
    const now = [...lines.slice(0, first), ...moved]
    picked.forEach((line, i) => {
      const l = read(line, depth)
      if (kinds[first + i] === INSIDE || l.depth !== depth || l.indent !== base.indent || !ordered(l)) return
      const m = read(moved[i], depth)
      const prev = above(now, kinds, first + i, m.indent, depth)
      if (!prev && !near) return
      const follows = prev && prev.indent === m.indent && ordered(prev) && prev.marker.slice(-1) === l.marker.slice(-1)
      const head = m.quote + m.ws
      moved[i] = now[first + i] = head + numbered(l, follows ? parseInt(prev.marker, 10) + 1 : 1) + moved[i].slice(head.length + l.marker.length)
    })
  }

  const from = lineStart(value, start)
  const old = picked.join('\n')
  const insert = moved.join('\n')
  if (insert === old) return null
  const to = from + old.length
  const n = picked.length - 1
  const col = (/** @type {number} */ i, /** @type {number} */ c) => moveCol(read(picked[i], depth).quote, picked[i], moved[i], c)
  return {
    from, to, insert,
    start: from + col(0, start - from),
    end: end > to
      ? end + insert.length - old.length
      : from + insert.length - moved[n].length + col(n, end - (to - picked[n].length)),
  }
}
