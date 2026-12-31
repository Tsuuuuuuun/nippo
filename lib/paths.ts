// 公開するサイトの中でのパス。リンクと、書き出すファイルの名前の両方に使う。
import path from 'node:path'

export const dayPath = (iso: string) => `/${iso.replaceAll('-', '/')}/`
export const monthPath = (key: string) => `/${key.replace('-', '/')}/`
export const yearPath = (year: string) => `/${year}/`
export const ogPath = (iso: string) => `${dayPath(iso)}og.png`
export const mdPath = (iso: string) => `/${iso.replaceAll('-', '/')}.md`

/** 画面に出すときの短いパス。root の外なら、そのまま返す */
export const shortPath = (root: string, p: string) => p.startsWith(root + path.sep) ? path.relative(root, p) : p
