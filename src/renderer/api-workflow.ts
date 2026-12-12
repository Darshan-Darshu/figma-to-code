import { apiContextText, type ApiSheetMapping, type ApiSource } from '../shared/generation/api-source.js'

export function mountApiWorkflow(host: HTMLElement): void {
  const sources: ApiSource[] = []
  const mappings: ApiSheetMapping[] = []
  let target = ''
  let busy = false
  let reviewed = false
  let error = ''
  let offset = 0
  const tools = document.createElement('div')
  tools.className = 'plan-toolbar'
  const projects = command('Projects', 'Back to projects', async () => { document.querySelector<HTMLButtonElement>('#close-project')?.click() })
  projects.classList.add('api-projects')
  const add = command('Add context', 'Import Excel, Word or PDF context', async () => {
    const result = await window.api.importApiContext()
    if (!result.ok) { if (!result.cancelled) error = result.message; return }
    for (const source of result.sources) {
      if (sources.some((item) => item.id === source.id)) continue
      sources.push(source)
      for (const sheet of source.sheets) mappings.push({ sourceId: source.id, sheet: sheet.name, headerRow: sheet.rows[0]?.number ?? 1, methodColumn: null, pathColumn: null, included: true })
    }
    reviewed = false
  })
  const folder = command('Select project folder', 'Select API project folder', async () => {
    const result = await window.api.chooseApiFolder()
    if (result.ok) target = result.projectDir
    else if (!result.cancelled) error = result.message
  })
  const open = command('Open in editor', 'Open API project in editor', async () => {
    const result = await window.api.prepareApiEditor({ sourceIds: sources.map((source) => source.id), mappings, reviewed })
    if (!result.ok) error = result.message
  })
  tools.append(projects, add, folder, open)
  const folderLabel = document.createElement('p')
  folderLabel.className = 'plan-folder'
  const list = document.createElement('div')
  const preview = document.createElement('textarea')
  preview.className = 'api-context-preview'
  preview.readOnly = true
  preview.rows = 12
  preview.ariaLabel = 'API context preview'
  const pages = document.createElement('div')
  pages.className = 'plan-toolbar'
  const previous = command('Previous', 'Previous context page', async () => { offset = Math.max(0, offset - 12_000) })
  const next = command('Next', 'Next context page', async () => { offset += 12_000 })
  pages.append(previous, next)
  const reviewLabel = document.createElement('label')
  const review = document.createElement('input')
  review.type = 'checkbox'
  review.addEventListener('change', () => { reviewed = review.checked; paint() })
  reviewLabel.append(review, ' Context reviewed')
  const message = document.createElement('p')
  message.setAttribute('role', 'status')
  host.append(tools, folderLabel, list, preview, pages, reviewLabel, message)
  paint()

  function command(label: string, title: string, action: () => Promise<void>): HTMLButtonElement {
    const button = document.createElement('button')
    button.type = 'button'; button.className = 'anno-button'; button.textContent = label; button.title = title
    button.addEventListener('click', () => {
      busy = true; error = ''; paint()
      void action().catch((cause: unknown) => { error = cause instanceof Error ? cause.message : 'The API action failed.' }).finally(() => { busy = false; paint() })
    })
    return button
  }

  function paint(): void {
    folderLabel.textContent = target || 'No project folder selected.'
    list.replaceChildren()
    for (const source of sources) {
      const section = document.createElement('section')
      const heading = document.createElement('h3')
      heading.textContent = source.name
      const remove = command('Remove', `Remove ${source.name}`, async () => {
        sources.splice(sources.indexOf(source), 1)
        for (let index = mappings.length - 1; index >= 0; index--) if (mappings[index]?.sourceId === source.id) mappings.splice(index, 1)
        reviewed = false; offset = 0
      })
      remove.disabled = busy
      section.append(heading, remove)
      for (const sheet of source.sheets) {
        const mapping = mappings.find((item) => item.sourceId === source.id && item.sheet === sheet.name)!
        const sheetLabel = document.createElement('label')
        const include = document.createElement('input')
        include.type = 'checkbox'; include.checked = mapping.included; include.disabled = busy
        include.addEventListener('change', () => { mapping.included = include.checked; reviewed = false; paint() })
        sheetLabel.append(include, ` ${sheet.name}`)
        const header = document.createElement('input')
        header.type = 'number'; header.min = '1'; header.value = String(mapping.headerRow); header.ariaLabel = `Header row for ${sheet.name}`; header.disabled = busy
        header.addEventListener('change', () => { mapping.headerRow = Number(header.value); reviewed = false; paint() })
        section.append(sheetLabel, header)
        for (const field of ['methodColumn', 'pathColumn'] as const) {
          const label = document.createElement('label')
          label.textContent = field === 'methodColumn' ? 'HTTP method' : 'Endpoint path'
          const select = document.createElement('select')
          select.ariaLabel = label.textContent
          select.disabled = busy || !mapping.included
          const none = document.createElement('option'); none.value = ''; none.textContent = 'Requirements only'; select.append(none)
          const row = sheet.rows.find((item) => item.number === mapping.headerRow)
          row?.cells.forEach((cell, index) => { const option = document.createElement('option'); option.value = String(index); option.textContent = cell || `Column ${index + 1}`; select.append(option) })
          select.value = mapping[field] === null ? '' : String(mapping[field])
          select.addEventListener('change', () => { mapping[field] = select.value === '' ? null : Number(select.value); reviewed = false; paint() })
          label.append(select); section.append(label)
        }
      }
      list.append(section)
    }
    let text = ''
    let valid = false
    let validationError = ''
    try { text = apiContextText({ sources, mappings }); valid = true } catch (cause) { validationError = cause instanceof Error ? cause.message : 'Review API context.' }
    offset = Math.min(offset, Math.max(0, Math.ceil(text.length / 12_000) - 1) * 12_000)
    preview.value = text.slice(offset, offset + 12_000)
    preview.hidden = !sources.length
    previous.disabled = busy || offset === 0
    next.disabled = busy || offset + 12_000 >= text.length
    pages.hidden = text.length <= 12_000
    review.checked = reviewed; review.disabled = busy || !valid
    add.disabled = busy; folder.disabled = busy
    open.disabled = busy || !target || !reviewed || !valid
    message.textContent = error || (sources.length ? validationError : '')
  }
}