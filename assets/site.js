// Shared by every page: Chinese line breaks, copy buttons, and on posts the
// reading progress, the contents highlight and larger pictures.
(() => {
  'use strict'
  const zh = document.documentElement.lang.startsWith('zh')
  const HAN = /[\u4e00-\u9fff]/

  // A browser may break Chinese between any two characters, which splits words
  // like 工具 across two lines. This puts <wbr> between words and the CSS class
  // turns off every other break. A heading with short clauses only breaks after
  // punctuation. Without Intl.Segmenter the text wraps the way it always did.
  const segmenter = zh && window.Intl && Intl.Segmenter ? new Intl.Segmenter('zh', { granularity: 'word' }) : null
  const CLAUSE = /[^，、：？。；]+[，、：？。；]*|[，、：？。；]+/g

  function words(text) {
    const parts = []
    let current = ''
    for (const { segment } of segmenter.segment(text)) {
      const last = current.slice(-1)
      const keep =
        // closing marks and spaces stay with the word before them
        /^[，。、：；？！）」”’…%》\s]/.test(segment) ||
        // opening marks and digits stay with the word after them
        /[（「“‘《\d踩]$/.test(current) ||
        // 1:30 and 3.12
        (/^[:.]/.test(segment) && /\d$/.test(current)) ||
        (/\d[:.]$/.test(current) && /^\d/.test(segment)) ||
        // a lone character joins a short word, unless it is a connecting word
        (segment.length === 1 && HAN.test(segment) && HAN.test(last) && current.length < 4 && !'和的在或与是把被就也都'.includes(current))
      if (current && !keep) {
        parts.push(current)
        current = ''
      }
      current += segment
    }
    if (current) parts.push(current)
    return parts
  }

  function wrapChinese(root) {
    if (!segmenter || !root) return
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    const nodes = []
    while (walker.nextNode()) {
      const node = walker.currentNode
      if (HAN.test(node.data) && node.data.trim().length > 4 && !node.parentElement.closest('svg, pre, script, textarea, button, .zh-wrap')) nodes.push(node)
    }
    const parents = new Set()
    for (const node of nodes) {
      const parent = node.parentElement
      // Text placed straight in a flex or grid box would become many items.
      if (/flex|grid/.test(getComputedStyle(parent).display)) continue
      const clauses = node.data.match(CLAUSE)
      const heading = parent.closest('h1, h2, h3, .post-row-title')
      const parts = heading && clauses.length > 1 && clauses.every(c => c.length < 13) ? clauses : words(node.data)
      const out = document.createDocumentFragment()
      parts.forEach((part, i) => {
        if (i) out.append(document.createElement('wbr'))
        out.append(part)
      })
      node.replaceWith(out)
      parents.add(parent)
    }
    parents.forEach(p => p.classList.add('zh-wrap'))
  }
  window.wrapChinese = wrapChinese
  wrapChinese(document.body)

  // --- copy buttons ---------------------------------------------------------

  const label = zh ? { copy: '复制', copied: '已复制', manual: '请手动选中复制' } : { copy: 'Copy', copied: 'Copied', manual: 'Select the text to copy' }
  const icon = path => `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`
  const COPY = '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 012-2h8"/>'
  const DONE = '<path d="M5 12.5l4.5 4.5L19 7.5"/>'

  async function copy(button, text) {
    const say = button.querySelector('span')
    const svg = button.querySelector('svg')
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      say.textContent = label.manual
      return
    }
    button.classList.add('copied')
    svg.innerHTML = DONE
    say.textContent = label.copied
    clearTimeout(button.timer)
    button.timer = setTimeout(() => {
      button.classList.remove('copied')
      svg.innerHTML = COPY
      say.textContent = label.copy
    }, 1600)
  }

  document.querySelectorAll('.prose div.highlighter-rouge').forEach(block => {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'code-copy'
    button.innerHTML = `${icon(COPY)}<span>${label.copy}</span>`
    button.addEventListener('click', () => copy(button, block.querySelector('pre').textContent.replace(/\n$/, '')))
    block.append(button)
  })
  document.querySelectorAll('[data-copy]').forEach(button => {
    button.addEventListener('click', () => copy(button, button.dataset.copy))
  })

  // --- posts ----------------------------------------------------------------

  const article = document.querySelector('article.prose')
  if (!article) return

  const bar = document.querySelector('.progress')
  const headings = [...article.querySelectorAll('h2[id]')]
  const links = [...document.querySelectorAll('.toc ol a')]
  let queued = false
  function update() {
    queued = false
    const box = article.getBoundingClientRect()
    const read = (innerHeight * 0.6 - box.top) / box.height
    bar.style.transform = `scaleX(${Math.min(1, Math.max(0, read))})`
    let current = 0
    headings.forEach((h, i) => { if (h.getBoundingClientRect().top < innerHeight * 0.35) current = i })
    links.forEach((a, i) => {
      if (i === current) a.setAttribute('aria-current', 'true')
      else a.removeAttribute('aria-current')
    })
  }
  const queue = () => {
    if (queued) return
    queued = true
    requestAnimationFrame(update)
  }
  addEventListener('scroll', queue, { passive: true })
  addEventListener('resize', queue, { passive: true })
  update()

  // On a phone the contents box closes once a section is picked.
  document.querySelector('.toc-mobile')?.addEventListener('click', event => {
    if (event.target.closest('a')) event.currentTarget.open = false
  })

  if (!window.HTMLDialogElement) return
  const dialog = document.createElement('dialog')
  dialog.className = 'zoom'
  dialog.setAttribute('aria-label', zh ? '放大图片' : 'Larger picture')
  dialog.append(document.createElement('img'))
  dialog.addEventListener('click', () => dialog.close())
  document.body.append(dialog)
  article.querySelectorAll('img').forEach(img => {
    if (img.closest('a')) return
    img.tabIndex = 0
    img.setAttribute('role', 'button')
    const open = () => {
      dialog.firstChild.src = img.currentSrc || img.src
      dialog.firstChild.alt = img.alt
      dialog.showModal()
    }
    img.addEventListener('click', open)
    img.addEventListener('keydown', event => {
      if (event.key !== 'Enter' && event.key !== ' ') return
      event.preventDefault()
      open()
    })
  })
})()
