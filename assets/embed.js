// X のポスト。HTML に入っているのは文字のほうで、埋め込みは画面に近づいたときに読みに行く。
// 読み込めて高さが届いたら入れ替える。届かなければ文字のまま残る。
// 閉じた見出しの中は画面に出ていないので、開くまで何も取りに行かない。
(() => {
  const frames = new Map()
  addEventListener('message', (e) => {
    if (e.origin !== 'https://platform.twitter.com') return
    const call = e.data && e.data['twttr.embed']
    const height = /resize/.test(call?.method || '') && call.params?.[0]?.height
    if (!height) return
    for (const [box, frame] of frames) {
      if (frame.contentWindow !== e.source) continue
      frame.style.height = `${height}px`
      box.classList.add('is-live')
    }
  })
  /** @param {HTMLElement} box */
  const load = (box) => {
    const frame = document.createElement('iframe')
    frame.title = 'X のポスト'
    frame.src = `https://platform.twitter.com/embed/Tweet.html?id=${encodeURIComponent(box.dataset.x ?? '')}&theme=light&dnt=true&lang=ja&hideThread=true`
    box.prepend(frame)
    frames.set(box, frame)
  }
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) { io.unobserve(e.target); load(/** @type {HTMLElement} */ (e.target)) }
  }, { rootMargin: '400px' })
  document.querySelectorAll('[data-x]').forEach((box) => io.observe(box))
})()
