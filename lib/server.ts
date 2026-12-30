// 監視と確認サーバ。変更があれば作り直し、site/ を公開先と同じ URL で見せる。--watch のときだけ読み込む。
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { editorHandler, local, INJECT } from '../scripts/editor.ts'
import { messageOf } from './errors.ts'
import { shortPath } from './paths.ts'
import { imageSizeOf } from './remote.ts'
import type { Store } from './remote.ts'

export interface ServerOptions {
  root: string
  content: string
  out: string
  store: Store
  build: () => Promise<void>
  /** 書く画面から公開してよいか */
  canDeploy: boolean
}

export function serve({ root, content, out, store, build, canDeploy }: ServerOptions) {
  // 変更を 100ms でまとめて作り直す。書く画面はこの完了を待ってから保存を返す。
  // ビルドは重ねない。走っている間に来た分は、終わってからもう一度走らせる。
  let timer: NodeJS.Timeout | undefined
  let waiting: { resolve: () => void, reject: (e: unknown) => void }[] = []
  let chain = Promise.resolve()
  const rebuild = () => new Promise<void>((resolve, reject) => {
    waiting.push({ resolve, reject })
    clearTimeout(timer)
    timer = setTimeout(() => {
      const done = waiting
      waiting = []
      chain = chain.then(build).then(
        () => done.forEach((w) => w.resolve()),
        (e) => { console.error('build error:', messageOf(e)); done.forEach((w) => w.reject(e)) },
      )
    }, 100)
  })
  fs.mkdirSync(content, { recursive: true })
  for (const target of [content, path.join(root, 'assets'), path.join(root, 'site.config.json')]) {
    fs.watch(target, { recursive: true }, () => { rebuild().catch(() => {}) })
  }

  // 書く画面は確認サーバのときだけ積み、手元から開いた HTML にだけ差し込む。site/ には書かない。
  const editor = editorHandler({
    content, root, rebuild, canDeploy,
    measureImage: imageSizeOf,
    rememberImageSize: store.sizes.set,
  })
  const MIME: Record<string, string> = {
    '.html': 'text/html; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
    '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.xml': 'application/xml',
    '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.webp': 'image/webp',
  }
  const port = Number(process.env.PORT) || 8889
  http.createServer(async (req, res) => {
    let url: string
    try { url = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname) } catch { res.writeHead(400).end(); return }
    if (await editor(req, res, url)) return
    let file = path.normalize(path.join(out, url))
    if (!file.startsWith(out + path.sep) && file !== out) { res.writeHead(403).end(); return }
    let code = 200
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) {
      // 公開先と同じく、末尾の / を補う
      if (!url.endsWith('/')) { res.writeHead(307, { Location: encodeURI(url) + '/' }).end(); return }
      file = path.join(file, 'index.html')
    }
    if (!fs.existsSync(file)) { file = path.join(out, '404.html'); code = 404 }
    if (!fs.existsSync(file)) { res.writeHead(503, { 'Content-Type': MIME['.txt'] }).end('ビルドできていない'); return }
    let data: string | Buffer = fs.readFileSync(file)
    if (path.extname(file) === '.html' && local(req)) data = String(data).replace(/<\/body>/i, () => INJECT + '</body>')
    res.writeHead(code, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' }).end(data)
  }).listen(port, () => console.log(`watching ${shortPath(root, content)}/ — http://localhost:${port}`))
}
