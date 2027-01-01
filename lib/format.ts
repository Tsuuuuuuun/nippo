// 保存するときに、見た目を変えずに直せるところだけを直す。
// このサイトは書いた記号をそのまま見せるので、記号の統一・番号の振り直し・表の整列はしない。
// 直すのは、行末を削るか行ごと消すかだけ（改行は LF にそろえる）。書く画面のカーソル合わせ（scripts/edit.js）もこれに頼っている。
import { parse, walk } from './markdown.ts'

// 記号のあとに空白まで打って、中身を書かなかった行。「42.」のような文章を消さないよう、空白のない記号だけの行は残す
const EMPTY_ITEM = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+(?:\[ \])?\s*$/

/**
 * 行末の空白、3行以上続く空行（1行にする）、末尾の空行と空の箇条書きを落とし、改行一つで終える。
 * 中身が残らなければ空文字を返す。コードブロックの中は、閉じ忘れたものも含めて触らない。
 */
export function formatDay(source: string): string {
  const text = source.replace(/\r\n?/g, '\n')
  const lines = text.replace(/\n$/, '').split('\n')
  // どこがコードかは、表示と同じ読み方で決める（引用や箇条書きの中の ``` や、字下げのコードも拾える）
  const code = new Set<number>()
  for (const t of walk(parse(text).tokens)) {
    if ((t.type !== 'fence' && t.type !== 'code_block') || !t.map) continue
    for (let i = t.map[0]; i < t.map[1]; i++) code.add(i)
  }

  let end = lines.length
  while (end && !code.has(end - 1) && (!lines[end - 1].trim() || EMPTY_ITEM.test(lines[end - 1]))) end--
  if (!end) return ''

  const out: string[] = []
  for (let i = 0; i < end; i++) {
    if (code.has(i)) { out.push(lines[i]); continue }
    // 「\ 」の空白を全部消すと行末の \ が改行の記法になり、文字として出なくなる。奇数個の \ のあとは一つ残す
    const line = lines[i].replace(/(\\*)([ \t]+)$/, (_, slashes: string, space: string) =>
      slashes + (slashes.length % 2 && i < end - 1 ? space[0] : ''))
    // 途中の行の全角空白は書いたまま残す。本文の終わりだけは全角も落とす（書く画面の trim と同じで、整形を入れる前からの保存の仕方）
    if (line) { out.push(i === end - 1 ? line.trimEnd() : line); continue }
    let next = i + 1
    while (next < end && !code.has(next) && /^[ \t]*$/.test(lines[next])) next++
    out.push(...Array<string>(next - i >= 3 ? 1 : next - i).fill(''))
    i = next - 1
  }
  return out.join('\n') + '\n'
}
