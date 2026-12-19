(() => {
  'use strict'
  const root = document.getElementById('portfolio')
  if (!root) return
  const form = document.getElementById('portfolio-filters')
  const search = document.getElementById('portfolio-search')
  const category = document.getElementById('portfolio-category')
  const tech = document.getElementById('portfolio-tech')
  const year = document.getElementById('portfolio-year')
  const status = document.getElementById('portfolio-status')
  const ownership = document.getElementById('portfolio-ownership')
  const filterToggle = document.getElementById('portfolio-filter-toggle')
  const moreToggle = document.getElementById('portfolio-more-toggle')
  const reset = document.getElementById('portfolio-reset')
  const output = document.getElementById('portfolio-count')
  const empty = document.getElementById('portfolio-empty')
  const cards = Array.from(root.querySelectorAll('.portfolio-card'))
  const isZh = document.documentElement.lang.toLowerCase().startsWith('zh')
  const match = (card, attribute, value) => !value || card.dataset[attribute] === value

  const controls = { q: search, category, tech, year, status, ownership }
  const selectControls = [category, tech, year, status, ownership]
  const secondaryControls = [year, ownership]
  const setFiltersOpen = open => {
    if (!form || !filterToggle) return
    form.dataset.filtersOpen = open ? 'true' : 'false'
    filterToggle.setAttribute('aria-expanded', open ? 'true' : 'false')
  }
  const setMoreOpen = open => {
    if (!form || !moreToggle) return
    form.dataset.moreOpen = open ? 'true' : 'false'
    moreToggle.setAttribute('aria-expanded', open ? 'true' : 'false')
  }
  const categoryAliases = { homelab: 'infra', experiments: 'algorithms' }
  const params = new URLSearchParams(location.search)
  for (const [key, control] of Object.entries(controls)) {
    let value = params.get(key)
    if (value && key === 'category') value = categoryAliases[value] || value
    if (value && (control === search || [...control.options].some(x => x.value === value))) control.value = value
  }
  setFiltersOpen(selectControls.some(control => Boolean(control.value)))
  setMoreOpen(secondaryControls.some(control => Boolean(control.value)))

  function saveFilters() {
    const url = new URL(location.href)
    for (const [key, control] of Object.entries(controls)) {
      if (control.value) url.searchParams.set(key, control.value)
      else url.searchParams.delete(key)
    }
    history.replaceState(null, '', url.pathname + url.search + url.hash)
  }

  function update() {
    const query = search.value.normalize('NFKC').trim().toLocaleLowerCase()
    let count = 0
    cards.forEach(card => {
      const visible = (!query || card.dataset.search.normalize('NFKC').toLocaleLowerCase().includes(query))
        && (!tech.value || JSON.parse(card.dataset.tech).includes(tech.value))
        && match(card, 'category', category.value)
        && match(card, 'year', year.value)
        && match(card, 'status', status.value)
        && match(card, 'ownership', ownership.value)
      card.hidden = !visible
      if (visible) count++
    })
    let anyActive = false
    for (const control of Object.values(controls)) {
      const active = Boolean(control.value.trim())
      control.dataset.filtered = active ? 'true' : 'false'
      if (active) anyActive = true
    }
    reset.dataset.active = anyActive ? 'true' : 'false'
    if (moreToggle) {
      const activeMoreCount = secondaryControls.filter(control => Boolean(control.value)).length
      moreToggle.dataset.active = activeMoreCount > 0 ? 'true' : 'false'
      moreToggle.textContent = isZh
        ? (activeMoreCount > 0 ? `更多筛选 (${activeMoreCount})` : '更多筛选')
        : (activeMoreCount > 0 ? `More filters (${activeMoreCount})` : 'More filters')
    }
    if (filterToggle) {
      const activeSelectCount = selectControls.filter(control => Boolean(control.value)).length
      filterToggle.dataset.active = activeSelectCount > 0 ? 'true' : 'false'
      filterToggle.textContent = isZh
        ? (activeSelectCount > 0 ? `筛选 (${activeSelectCount})` : '筛选')
        : (activeSelectCount > 0 ? `Filters (${activeSelectCount})` : 'Filters')
    }
    output.textContent = isZh ? `显示${count}个项目，共${cards.length}个` : `Showing ${count} of ${cards.length} projects`
    empty.hidden = count !== 0
  }

  for (const control of Object.values(controls)) {
    control.addEventListener(control === search ? 'input' : 'change', () => { update(); saveFilters() })
  }
  if (moreToggle) {
    moreToggle.addEventListener('click', () => {
      setMoreOpen(form?.dataset.moreOpen !== 'true')
    })
  }
  if (filterToggle) {
    filterToggle.addEventListener('click', () => {
      setFiltersOpen(form?.dataset.filtersOpen !== 'true')
    })
  }
  reset.addEventListener('click', () => {
    for (const control of Object.values(controls)) control.value = ''
    saveFilters()
    update()
    search.focus()
  })
  update()
})()
