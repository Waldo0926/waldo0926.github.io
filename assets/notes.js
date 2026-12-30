// Project filter for /notes/. Rebuilds the list so a filtered view also has the
// newest 12 on top and the rest by month. The choice is kept as ?project=.
(() => {
  'use strict'
  const bar = document.getElementById('notes-filter')
  const list = document.getElementById('notes-list')
  if (!bar || !list) return
  const SHOWN = 12
  const zh = document.documentElement.lang.startsWith('zh')
  const buttons = [...bar.querySelectorAll('button')]
  const recent = list.querySelector('.notes-recent')
  const rows = [...list.querySelectorAll('.post-row')]
  const months = [...list.querySelectorAll('.month')]

  // A month can be missing from the first render when all its posts were in the
  // newest 12, so make one when the filter needs it.
  function monthFor(key) {
    let month = months.find(m => m.dataset.month === key)
    if (month) return month
    month = months[0].cloneNode(true)
    month.open = false
    month.dataset.month = key
    month.querySelector('div').replaceChildren()
    const [y, m] = key.split('-').map(Number)
    month.querySelector('.month-name').textContent = zh
      ? `${y} 年 ${m} 月`
      : new Date(y, m - 1).toLocaleString('en', { month: 'long', year: 'numeric' })
    months.push(month)
    return month
  }

  function show(project) {
    buttons.forEach(b => b.setAttribute('aria-pressed', String(b.dataset.project === project)))
    const matches = rows.filter(row => !project || row.dataset.project === project)
    recent.replaceChildren(...matches.slice(0, SHOWN))
    const used = []
    for (const row of matches.slice(SHOWN)) {
      const month = monthFor(row.dataset.month)
      if (!used.includes(month)) {
        used.push(month)
        month.querySelector('div').replaceChildren()
      }
      month.querySelector('div').append(row)
    }
    for (const month of used) {
      const n = month.querySelectorAll('.post-row').length
      month.querySelector('.month-count').textContent = zh ? `${n} 篇` : `${n} post${n === 1 ? '' : 's'}`
    }
    list.replaceChildren(recent, ...used)
  }

  bar.addEventListener('click', event => {
    const button = event.target.closest('button')
    if (!button) return
    const url = new URL(location.href)
    if (button.dataset.project) url.searchParams.set('project', button.dataset.project)
    else url.searchParams.delete('project')
    history.replaceState(null, '', url)
    show(button.dataset.project)
  })

  bar.hidden = false
  const project = new URLSearchParams(location.search).get('project') || ''
  if (project && buttons.some(b => b.dataset.project === project)) show(project)
})()
