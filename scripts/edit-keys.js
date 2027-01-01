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
  let open = ''
  let depth = 0
  return lines.map((line) => {
    const l = read(line, open ? depth : Infinity)
    if (open && l.depth === depth) { // 引用が終われば、その中のコードブロックも終わる
      const close = /^[ \t]*(`{3,}|~{3,})[ \t]*$/.exec(line.slice(l.quote.length))?.[1]
      if (close?.startsWith(open)) open = ''
      return INSIDE
    }
    const now = read(line)
    const start = /^[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)*(`{3,}(?!.*`)|~{3,})/.exec(line.slice(now.quote.length))
    open = start?.[1] ?? ''
    depth = now.depth
    return open ? FENCE : OUTSIDE
  })
}

/** n 行目より上で、字下げが indent 以下のいちばん近い項目。リストが切れていれば null @param {string[]} lines @param {number[]} kinds @param {number} n @param {number} indent @param {number} depth */
function above(lines, kinds, n, indent, depth) {
  for (let i = n - 1; i >= 0; i--) {
    if (kinds[i] === INSIDE) continue
    const l = read(lines[i], depth)
    if (!l.marker && !l.body) {
      if (l.depth < depth) return null
      continue
    }
    if (l.depth < depth) return null
    if (l.indent > indent) continue
    if (l.marker) return l
    // 項目の続きの行は読み飛ばし、見出し・罫線・空行のあとの段落ならそこで切れたと見る
    const blankBefore = i > 0 && !lines[i - 1].slice(read(lines[i - 1], depth).quote.length).trim()
    if (kinds[i] === FENCE || /^#{1,6}[ \t]/.test(l.body) || HR.test(l.body) || blankBefore) return null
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

/** 変わらなければ null @param {string} value @param {number} start @param {number} end @param {boolean} back Shift+Tab か @returns {Edit | null} */
export function tab(value, start, end, back) {
  const lines = value.split('\n')
  const kinds = fences(lines)
  const first = lineAt(value, start)
  // 行の頭で終わる選択に、その行は含めない
  const last = Math.max(first, lineAt(value, end) - (end > start && value[end - 1] === '\n' ? 1 : 0))
  const picked = lines.slice(first, last + 1)
  // 幅は、選んだうちの最初の行で決めて全部の行に使う。中の入れ子が崩れない
  const at = first + Math.max(0, picked.findIndex((s) => s.trim()))
  const code = kinds[at] === INSIDE
  if (code && !back && start === end) {
    return { from: start, to: end, insert: ' '.repeat(STEP), start: start + STEP, end: start + STEP }
  }

  // 引用の中の項目は記号のうしろで、ただの引用は行ごと動かす
  const depth = !code && read(lines[at]).marker ? read(lines[at]).depth : 0
  const base = read(lines[at], depth)
  const near = code ? null : above(lines, kinds, at, back ? base.indent - 1 : base.indent, depth)
  let by = STEP
  if (near && back) by = Math.min(near.inner - near.indent, base.indent - (base.indent > near.inner ? near.inner : near.indent))
  else if (near && near.inner > base.indent) by = near.inner - base.indent

  const moved = picked.map((line) => {
    if (!line.trim() && first !== last) return line
    const { quote } = read(line, depth)
    const rest = line.slice(quote.length)
    return quote + (back ? rest.replace(new RegExp(`^(?:\\t| {1,${by}})`), '') : ' '.repeat(by) + rest)
  })
  // 1 以外から始まる番号は、上の項目の文章の続きと読まれて入れ子にならない。移った先で振り直す
  if (!code && ordered(base) && moved[at - first] !== lines[at]) {
    const { indent } = read(moved[at - first], depth)
    const prev = above(lines, kinds, first, indent, depth)
    let num = prev && prev.indent === indent && ordered(prev) && prev.marker.slice(-1) === base.marker.slice(-1) ? parseInt(prev.marker, 10) + 1 : 1
    if (prev) picked.forEach((line, i) => {
      const l = read(line, depth)
      if (kinds[first + i] === INSIDE || l.depth !== depth || l.indent !== base.indent || !ordered(l)) return
      const m = read(moved[i], depth)
      const head = m.quote + m.ws
      moved[i] = head + numbered(l, num++) + moved[i].slice(head.length + l.marker.length)
    })
  }

  const from = lineStart(value, start)
  const old = picked.join('\n')
  const insert = moved.join('\n')
  if (insert === old) return null
  // 記号より前が変わるだけなので、行の終わりからの距離を保てばカーソルは同じ文字に付く
  const newStart = from + Math.max(0, start - from + moved[0].length - picked[0].length)
  const lastStart = from + insert.length - moved[moved.length - 1].length
  return {
    from, to: from + old.length, insert,
    start: newStart,
    end: start === end ? newStart : Math.max(lastStart, end + insert.length - old.length),
  }
}
