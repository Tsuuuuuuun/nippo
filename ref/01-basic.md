日記サイトの写真まわりとページ遷移を直した。どちらも原因は読み込みの順番と前提の思い込み。

- 縦写真の枠が横長になる不具合を修正
- 一覧から日ページへの遷移で、記事が動かない不具合を修正
- 地図の座標の丸めは明日に回す

# 写真の縦横とEXIF

スマホの縦写真を貼ると、読み込み中だけ横長の枠になった。ファイルに書かれた幅と高さは回転前の値で、向きは`Orientation`に別で入っている。5から8なら縦横を入れ替える。

```js
import { readFile } from 'node:fs/promises'

// 5〜8 は 90 度回っている
export async function imageSize(path) {
  const buf = await readFile(path)
  const size = readSize(buf)
  return exifOrientation(buf) >= 5
    ? { w: size.h, h: size.w }
    : size
}
```

向きを直接書き込んで保存し直す手もあるが、元の写真には触りたくないのでやめた。

# deferとpagereveal

`pagereveal`は最初の描画で飛んでくる。解析の終わりを待つ`defer`だと登録が間に合わず、行き先の記事に名前が付かなかった。

```diff
- <script src="/assets/vt.js" defer></script>
+ <script src="/assets/vt.js"></script>
```
