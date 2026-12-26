// Filters for the repository list on /projects/: keyword, area, technology,
// status, year and contribution. The choice is kept in the URL, so a link can
// open a filtered list.
(() => {
  'use strict'
  const bar = document.getElementById('portfolio-filter')
  const form = document.getElementById('portfolio-tools')
  if (!bar || !form) return
  const buttons = [...bar.querySelectorAll('button')]
  const groups = [...document.querySelectorAll('.repo-group')]
  const count = document.getElementById('portfolio-count')
  const empty = document.getElementById('portfolio-empty')
  const reset = document.getElementById('portfolio-reset')
  const selects = [...form.querySelectorAll('select')]
  const total = count.textContent
  // Old links used these names.
  const renamed = { homelab: 'infra', experiments: 'algorithms' }
  const norm = text => text.normalize('NFKC').toLowerCase()
  let category = ''

  function matches(row, terms) {
    const text = norm(row.dataset.names + ' ' + row.dataset.tech)
    return terms.every(term => text.includes(term)) && selects.every(({ name, value }) => {
      if (!value) return true
      return name === 'tech' ? JSON.parse(row.dataset.tech).includes(value) : row.dataset[name] === value
    })
  }

  function update() {
    const terms = norm(form.elements.q.value).split(/\s+/).filter(Boolean)
    let found = 0
    groups.forEach(group => {
      const inArea = !category || group.dataset.category === category
      let shown = 0
      group.querySelectorAll('.repo-row').forEach(row => {
        row.hidden = !(inArea && matches(row, terms))
        if (!row.hidden) shown += 1
      })
      group.hidden = !shown
      group.querySelector('h3 small').textContent = shown
      found += shown
    })
    buttons.forEach(b => b.setAttribute('aria-pressed', String(b.dataset.category === category)))
    count.textContent = String(found) === total ? total : `${found} / ${total}`
    empty.hidden = found > 0
    reset.hidden = !category && !terms.length && selects.every(s => !s.value)
  }

  function save() {
    const url = new URL(location.href)
    const values = { q: form.elements.q.value.trim(), category }
    selects.forEach(s => { values[s.name] = s.value })
    for (const [key, value] of Object.entries(values)) {
      if (value) url.searchParams.set(key, value)
      else url.searchParams.delete(key)
    }
    history.replaceState(null, '', url)
    update()
  }

  bar.addEventListener('click', event => {
    const button = event.target.closest('button')
    if (!button) return
    category = button.dataset.category
    save()
  })
  form.addEventListener('input', save)
  form.addEventListener('submit', event => event.preventDefault())
  reset.addEventListener('click', () => {
    category = form.elements.q.value = ''
    selects.forEach(s => { s.value = '' })
    save()
    form.elements.q.focus()
  })

  const params = new URLSearchParams(location.search)
  const asked = renamed[params.get('category')] || params.get('category')
  if (buttons.some(b => b.dataset.category === asked)) category = asked
  form.elements.q.value = params.get('q') || ''
  selects.forEach(s => {
    const value = params.get(s.name)
    if ([...s.options].some(o => o.value === value)) s.value = value
  })
  form.querySelector('details').open = selects.some(s => s.value)
  bar.hidden = form.hidden = false
  update()
  // The covers come first on this page, so a filtered link scrolls to the list.
  if (!reset.hidden && !location.hash) document.getElementById('portfolio').scrollIntoView()
})()
