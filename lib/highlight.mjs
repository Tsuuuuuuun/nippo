// コードの色分け。配色は Shiki に同梱の github-light をそのまま使う。
// 地の文字だけは色を付けず、本文と同じ黒にする。
import { createHighlighter, bundledLanguages, isSpecialLang } from 'shiki'
import { esc } from './markdown.mjs'

const THEME = 'github-light'

let shiki
const warned = new Set()

/** 使う言語を先に読み込む。返す関数は同期で、知らない言語はそのままの文字で返す */
export async function highlighter(langs) {
  shiki ??= await createHighlighter({ themes: [THEME], langs: [] })
  for (const lang of new Set(langs.map((l) => l.toLowerCase()))) {
    if (!lang || isSpecialLang(lang)) continue
    if (lang in bundledLanguages) await shiki.loadLanguage(lang)
    else if (!warned.has(lang)) {
      warned.add(lang)
      console.warn(`code: 「${lang}」は色分けできない言語名。色なしで出す`)
    }
  }
  return (code, lang) => {
    const l = lang.toLowerCase()
    if (!l || !(l in bundledLanguages)) return esc(code)
    const { tokens, fg } = shiki.codeToTokens(code, { lang: l, theme: THEME })
    return tokens.map((line) => line.map((t) => {
      const css = [
        t.color && t.color.toLowerCase() !== fg.toLowerCase() && `color:${t.color}`,
        t.fontStyle > 0 && (t.fontStyle & 2) && 'font-weight:700',
      ].filter(Boolean).join(';')
      return css ? `<span style="${css}">${esc(t.content)}</span>` : esc(t.content)
    }).join('')).join('\n')
  }
}
