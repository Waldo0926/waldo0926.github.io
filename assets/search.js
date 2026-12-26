// Search on /search/. Posts are matched on their full text, repositories on
// name, description and tech. Nothing typed here leaves the browser.
(() => {
  'use strict'
  const form = document.getElementById('blog-search')
  if (!form) return
  const $ = id => document.getElementById(id)
  const input = $('blog-search-input')
  const count = $('blog-search-count')
  const error = $('blog-search-error')
  const none = $('search-none')
  const topics = $('search-topics')
  const postBox = $('search-posts')
  const repoBox = $('search-repos')
  const repos = [...repoBox.querySelectorAll('.repo-row')]
  const lang = document.documentElement.lang
  const zh = lang.startsWith('zh')
  const LIMIT = 60
  const norm = value => String(value || '').normalize('NFKC').toLocaleLowerCase()
  const has = (text, terms) => { const t = norm(text); return terms.every(term => t.includes(term)) }
  let posts = null

  // Text with the search terms wrapped in <mark>.
  function marked(text, terms) {
    const out = document.createDocumentFragment()
    const lower = text.toLocaleLowerCase()
    // Some letters change length in lower case, which would shift the marks.
    if (lower.length !== text.length) { out.append(text); return out }
    let at = 0
    while (at < text.length) {
      let start = -1
      let length = 0
      for (const term of terms) {
        const i = lower.indexOf(term, at)
        if (i >= 0 && (start < 0 || i < start)) { start = i; length = term.length }
      }
      if (start < 0) break
      const mark = document.createElement('mark')
      mark.textContent = text.slice(start, start + length)
      out.append(text.slice(at, start), mark)
      at = start + length
    }
    out.append(text.slice(at))
    return out
  }

  function element(tag, className, ...children) {
    const e = document.createElement(tag)
    if (className) e.className = className
    e.append(...children)
    return e
  }

  // Same markup as _includes/post-row.html.
  function postRow(post, terms) {
    const row = element('a', post.cover ? 'post-row' : 'post-row post-row--plain')
    row.href = post.url
    row.append(
      element('time', '', post.date),
      element('span', 'post-row-text',
        element('span', 'post-row-title', marked(post.title, terms)),
        element('span', 'post-row-desc', marked(post.description, terms)),
        element('span', 'post-row-topic', post.topic)))
    if (post.cover) {
      const img = element('img')
      img.alt = ''
      img.loading = 'lazy'
      img.src = post.cover
      row.append(element('span', 'post-row-cover', img))
    }
    return row
  }

  function render() {
    const query = input.value.trim()
    const terms = norm(query).split(/\s+/).filter(Boolean)
    const idle = !terms.length
    $('search-recent').hidden = !idle
    $('search-topics-label').hidden = !idle

    const foundRepos = idle ? [] : repos.filter(row => has(row.dataset.names + ' ' + row.dataset.tech, terms))
    repos.forEach(row => { row.hidden = !foundRepos.includes(row) })
    repoBox.hidden = !foundRepos.length
    repoBox.querySelector('.small').textContent = foundRepos.length

    // Posts with the words in the title or summary come before the ones that
    // only mention them in the text.
    const all = idle || !posts ? [] : posts.filter(p => has(p.all, terms))
    const near = all.filter(p => has(p.head, terms))
    const found = [...near, ...all.filter(p => !near.includes(p))]
    postBox.hidden = !found.length
    postBox.querySelector('.small').textContent = found.length > LIMIT ? `${LIMIT} / ${found.length}` : found.length
    postBox.querySelector('.section-head + div').replaceChildren(...found.slice(0, LIMIT).map(p => postRow(p, terms)))
    if (window.wrapChinese) window.wrapChinese(postBox)

    const empty = !idle && Boolean(posts) && !found.length && !foundRepos.length
    none.hidden = !empty
    none.querySelector('h2 span').textContent = query
    topics.hidden = !idle && !empty
    if (idle || !posts) count.textContent = ''
    else count.textContent = zh
      ? `找到 ${found.length} 篇文章，${foundRepos.length} 个项目`
      : `${found.length} posts and ${foundRepos.length} projects found`
  }

  function save() {
    const url = new URL(location.href)
    if (input.value.trim()) url.searchParams.set('q', input.value.trim())
    else url.searchParams.delete('q')
    history.replaceState(null, '', url)
  }

  input.addEventListener('input', () => { save(); render() })
  form.addEventListener('submit', event => event.preventDefault())
  topics.addEventListener('click', event => {
    const link = event.target.closest('[data-q]')
    if (!link || event.metaKey || event.ctrlKey) return
    event.preventDefault()
    input.value = link.dataset.q
    save()
    render()
  })

  input.value = new URLSearchParams(location.search).get('q') || ''
  render()
  fetch(form.dataset.index, { cache: 'no-cache' })
    .then(response => { if (!response.ok) throw new Error(response.status); return response.json() })
    .then(data => {
      posts = data.filter(p => p.lang === lang).map(p => {
        const head = [p.title, p.description, p.project, p.topic].join(' ')
        return { ...p, head, all: `${head} ${p.content}` }
      })
      render()
    })
    .catch(() => { error.hidden = false })
})()
