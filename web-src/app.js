import { parquetMetadata, parquetRead, parquetSchema } from 'hyparquet'
import { compressors } from 'hyparquet-compressors'

const PAGE_SIZES = [50, 100, 500]
const CHUNK_SIZE = 1024 * 1024

const state = {
  name: '',
  buffer: null,
  metadata: null,
  schema: null,
  totalRows: 0,
  rows: [],
  tab: 'data',
  page: 1,
  pageSize: 50,
  loading: false,
  error: '',
  notice: '',
}

const app = () => document.getElementById('app')
const el = (html) => {
  const template = document.createElement('template')
  template.innerHTML = html.trim()
  return template.content.firstElementChild
}
const esc = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c])
const fmtInt = (n) => Number(n).toLocaleString('en-US')

function fmtBytes(n) {
  n = Number(n || 0)
  if (n < 1024) return `${n} B`
  const units = ['KiB', 'MiB', 'GiB', 'TiB']
  let i = -1
  do { n /= 1024; i++ } while (n >= 1024 && i < units.length - 1)
  return `${n.toFixed(n < 10 ? 1 : 0)} ${units[i]}`
}

function fmtScalar(value) {
  if (value === null || value === undefined) return 'null'
  if (typeof value === 'bigint') return value.toString()
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (value instanceof Date) return value.toISOString()
  if (value instanceof Uint8Array) {
    const hex = Array.from(value.subarray(0, 16)).map((b) => b.toString(16).padStart(2, '0')).join('')
    return `0x${hex}${value.length > 16 ? '…' : ''} (${value.length} B)`
  }
  if (typeof value === 'object') {
    try { return JSON.stringify(value) } catch { return String(value) }
  }
  return String(value)
}

function toArrayBuffer(bytes) {
  if (bytes && typeof bytes === 'object' && bytes.data && !ArrayBuffer.isView(bytes)) bytes = bytes.data
  // Copy into this realm's ArrayBuffer: bytes may arrive from the IDE bridge as
  // a cross-realm Uint8Array, which libraries like hyparquet do not recognise.
  if (bytes instanceof ArrayBuffer) return bytes.slice(0)
  if (ArrayBuffer.isView(bytes) || (bytes && typeof bytes.length === 'number')) {
    return new Uint8Array(bytes).buffer
  }
  throw new Error('The IDE did not return file bytes')
}

async function readOpenedFile() {
  const doc = window.openidea?.document
  if (!doc) return null
  let name = 'dataset.parquet'
  try { name = (await doc.get())?.name || name } catch { /* binary editor may not have a text document */ }

  if (typeof doc.bytes === 'function') {
    try {
      const bytes = await doc.bytes()
      if (bytes) return { name, bytes }
    } catch { /* fall through to readRange below */ }
  }
  if (typeof doc.readRange === 'function') {
    const size = typeof doc.size === 'function' ? Number(await doc.size()) : 0
    const chunks = []
    let offset = 0
    while (offset < size) {
      const chunk = await doc.readRange(offset, Math.min(CHUNK_SIZE, size - offset))
      if (!chunk || !chunk.byteLength) break
      chunks.push(new Uint8Array(chunk))
      offset += chunk.byteLength
    }
    if (chunks.length) {
      const merged = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0))
      let pos = 0
      for (const chunk of chunks) { merged.set(chunk, pos); pos += chunk.length }
      return { name, bytes: merged }
    }
  }
  return null
}

async function openFileFromDialog() {
  if (!window.openidea?.openFile) {
    state.notice = 'Open a .parquet file from the Project view instead.'
    render()
    return
  }
  try {
    const picked = await window.openidea.openFile()
    if (!picked) return
    await loadFile(picked.name || 'dataset.parquet', picked.data)
  } catch (error) {
    state.error = `Could not open file: ${error?.message || error}`
    render()
  }
}

function flattenSchema(tree) {
  const out = []
  // The outermost node is the file's schema root, whatever the producer named it
  // ("schema", Spark's "spark_schema", "root", ...): skip it structurally and keep
  // its children at depth 0. Nested groups stay top-level columns at depth 0.
  const walk = (node, depth, isRoot) => {
    if (isRoot && node.children?.length) {
      node.children.forEach((child) => walk(child, depth, false))
      return
    }
    out.push({ element: node.element, path: node.path?.join('.') || node.element?.name || '', depth })
    node.children?.forEach((child) => walk(child, depth + 1, false))
  }
  walk(tree, 0, true)
  return out
}

function columnChunks(metadata, groupIndex = 0) {
  const byPath = new Map()
  const group = metadata.row_groups[groupIndex]
  for (const chunk of group?.columns || []) {
    const md = chunk.meta_data
    if (md) byPath.set(md.path_in_schema.join('.'), md)
  }
  return byPath
}

function renderShell() {
  app().innerHTML = `
    <div class="topbar">
      <div class="filename"><span class="file-badge">PQ</span><span id="file-name">${esc(state.name)}</span></div>
      <div class="summary" id="summary"></div>
    </div>
    <nav class="tabs" id="tabs">
      <button class="tab" data-tab="data" type="button">Data</button>
      <button class="tab" data-tab="schema" type="button">Schema</button>
      <button class="tab" data-tab="metadata" type="button">Metadata</button>
    </nav>
    <main class="content">
      <section id="pane-data" class="pane"></section>
      <section id="pane-schema" class="pane"></section>
      <section id="pane-metadata" class="pane"></section>
    </main>
    <footer class="statusbar"><span id="status"></span></footer>
  `
}

function renderLanding(error) {
  app().innerHTML = `
    <div class="landing">
      <div class="landing-card">
        <div class="landing-icon">▦</div>
        <h1>Parquet Viewer</h1>
        <p>Preview a Parquet file with its data, schema and file metadata.</p>
        <button class="primary" data-open-file type="button">Open .parquet file…</button>
        <div class="hint">
          <p>Or open your project in OpenIDEA, find a <code>.parquet</code> file under <code>data/</code> in the Project view and double-click it — it opens in this viewer automatically.</p>
          ${error ? `<p class="error">${esc(error)}</p>` : ''}
        </div>
      </div>
    </div>
  `
}

function renderSummary() {
  const m = state.metadata
  const bits = [
    `${fmtInt(state.totalRows)} rows`,
    `${fmtInt(m.schema.filter((e) => e.num_children === undefined).length)} columns`,
    `${fmtInt(m.row_groups.length)} row group${m.row_groups.length === 1 ? '' : 's'}`,
    fmtBytes(state.buffer.byteLength),
  ]
  document.getElementById('summary').innerHTML = bits.map((b) => `<span class="chip">${esc(b)}</span>`).join('')
  document.getElementById('file-name').textContent = state.name
}

function renderTabs() {
  for (const tab of document.querySelectorAll('.tab')) {
    tab.classList.toggle('active', tab.dataset.tab === state.tab)
  }
  for (const pane of document.querySelectorAll('.pane')) {
    pane.classList.toggle('active', pane.id === `pane-${state.tab}`)
  }
}

function renderData() {
  const pane = document.getElementById('pane-data')
  if (!pane) return
  const totalPages = Math.max(1, Math.ceil(state.totalRows / state.pageSize))
  const start = (state.page - 1) * state.pageSize
  const columns = flattenSchema(state.schema).filter((e) => e.depth === 0)
  const options = PAGE_SIZES.map((n) => `<option value="${n}" ${n === state.pageSize ? 'selected' : ''}>${n}</option>`).join('')

  let table = ''
  if (state.loading) {
    table = '<div class="empty">Reading rows…</div>'
  } else if (state.error) {
    table = `<div class="empty error">${esc(state.error)}</div>`
  } else if (!state.rows.length) {
    table = '<div class="empty">No rows in this page.</div>'
  } else {
    const head = columns.map((c) => `<th>${esc(c.element.name)}<small>${esc(c.element.type || 'GROUP')}</small></th>`).join('')
    const body = state.rows.map((row, i) => {
      const cells = columns.map((c) => {
        const key = c.element.name
        const full = fmtScalar(row[key])
        const short = full.length > 180 ? `${full.slice(0, 180)}…` : full
        return `<td class="cell ${full === 'null' ? 'is-null' : ''}" title="${esc(full)}" data-expand-cell>${esc(short)}</td>`
      }).join('')
      return `<tr><td class="rownum">${fmtInt(start + i + 1)}</td><td class="copycol"><button class="icon-btn" data-copy-row="${start + i + 1}" title="Copy row as JSON" type="button">⧉</button></td>${cells}</tr>`
    }).join('')
    table = `<div class="table-scroll"><table><thead><tr><th class="rownum">#</th><th class="copycol"></th>${head}</tr></thead><tbody>${body}</tbody></table></div>`
  }

  pane.innerHTML = `
    <div class="toolbar">
      <label>Rows per page <select id="page-size">${options}</select></label>
      <div class="spacer"></div>
      <button class="nav-btn" data-page="first" type="button" ${state.page <= 1 ? 'disabled' : ''}>« First</button>
      <button class="nav-btn" data-page="prev" type="button" ${state.page <= 1 ? 'disabled' : ''}>‹ Prev</button>
      <span class="page-indicator">Page ${fmtInt(state.page)} / ${fmtInt(totalPages)}</span>
      <button class="nav-btn" data-page="next" type="button" ${state.page >= totalPages ? 'disabled' : ''}>Next ›</button>
      <button class="nav-btn" data-page="last" type="button" ${state.page >= totalPages ? 'disabled' : ''}>Last »</button>
    </div>
    ${table}
  `
}

function renderSchema() {
  const pane = document.getElementById('pane-schema')
  if (!pane) return
  const chunks = columnChunks(state.metadata)
  const rows = flattenSchema(state.schema).map((entry) => {
    const e = entry.element
    const md = chunks.get(entry.path)
    const logical = e.logical_type?.type || e.converted_type || '—'
    const type = e.type ? `${e.type}${logical !== '—' ? ` <span class="muted">→ ${esc(logical)}</span>` : ''}` : '<span class="muted">GROUP</span>'
    const stats = md?.statistics
    const min = fmtScalar(stats?.min_value ?? stats?.min ?? '—')
    const max = fmtScalar(stats?.max_value ?? stats?.max ?? '—')
    const indent = entry.depth ? `<span class="indent" style="padding-left:${entry.depth * 16}px"></span>` : ''
    return `<tr>
      <td>${indent}${esc(e.name)}</td>
      <td>${type}</td>
      <td>${esc(e.repetition_type || '—')}</td>
      <td>${esc(md?.codec || '—')}</td>
      <td class="num">${md ? fmtInt(md.num_values) : '—'}</td>
      <td class="num">${md ? fmtBytes(md.total_compressed_size) : '—'}</td>
      <td class="num">${stats?.null_count === undefined ? '—' : fmtInt(stats.null_count)}</td>
      <td title="${esc(min)}">${esc(min)}</td>
      <td title="${esc(max)}">${esc(max)}</td>
    </tr>`
  }).join('')

  pane.innerHTML = `
    <div class="table-scroll"><table class="schema-table">
      <thead><tr><th>Name</th><th>Type</th><th>Mode</th><th>Codec</th><th>Values</th><th>Compressed</th><th>Nulls</th><th>Min</th><th>Max</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
  `
}

function renderMetadata() {
  const pane = document.getElementById('pane-metadata')
  if (!pane) return
  const m = state.metadata
  const codecs = [...new Set(m.row_groups.flatMap((g) => g.columns.map((c) => c.meta_data?.codec || '?')))]
  const facts = [
    ['File', state.name],
    ['File size', `${fmtBytes(state.buffer.byteLength)} (${fmtInt(state.buffer.byteLength)} bytes)`],
    ['Created by', m.created_by || '—'],
    ['Format version', m.version],
    ['Rows', fmtInt(m.num_rows)],
    ['Row groups', fmtInt(m.row_groups.length)],
    ['Schema elements', fmtInt(m.schema.length)],
    ['Compression codecs', codecs.join(', ') || '—'],
    ['Footer length', `${fmtBytes(m.metadata_length)} (${fmtInt(m.metadata_length)} bytes)`],
  ]
  const factRows = facts.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join('')

  const groupRows = m.row_groups.map((g, i) => `
    <tr><td class="num">${i + 1}</td><td class="num">${fmtInt(g.num_rows)}</td>
    <td class="num">${fmtInt(g.columns.length)}</td>
    <td class="num">${fmtBytes(g.total_byte_size)}</td>
    <td class="num">${fmtBytes(g.total_compressed_size ?? 0)}</td></tr>
  `).join('')

  const kvRows = (m.key_value_metadata || []).map((kv) => {
    const value = kv.value || ''
    const short = value.length > 240 ? `${value.slice(0, 240)}…` : value
    return `<tr><th>${esc(kv.key)}</th><td class="kv" title="${esc(value)}">${esc(short)}</td></tr>`
  }).join('')

  pane.innerHTML = `
    <div class="meta-grid">
      <section class="card"><h2>File</h2><table class="facts">${factRows}</table></section>
      <section class="card"><h2>Row groups</h2><div class="table-scroll"><table>
        <thead><tr><th>#</th><th>Rows</th><th>Columns</th><th>Uncompressed</th><th>Compressed</th></tr></thead>
        <tbody>${groupRows}</tbody></table></div></section>
      <section class="card"><h2>Key-value metadata</h2>
        ${kvRows ? `<table class="facts">${kvRows}</table>` : '<p class="muted">No key-value metadata.</p>'}
      </section>
    </div>
  `
}

function renderStatus() {
  const el = document.getElementById('status')
  if (!el) return
  const parts = []
  if (state.notice) parts.push(state.notice)
  if (state.error) parts.push(`Error: ${state.error}`)
  if (state.metadata && !state.error) {
    const start = (state.page - 1) * state.pageSize + 1
    const end = Math.min(state.page * state.pageSize, state.totalRows)
    parts.push(`Showing ${fmtInt(start)}–${fmtInt(end)} of ${fmtInt(state.totalRows)} rows`)
  }
  el.textContent = parts.join(' · ')
}

function render() {
  if (!state.metadata) return
  renderSummary()
  renderTabs()
  renderData()
  renderSchema()
  renderMetadata()
  renderStatus()
}

async function loadFile(name, bytes) {
  const buffer = toArrayBuffer(bytes)
  state.name = name
  state.buffer = buffer
  state.error = ''
  state.notice = ''
  state.metadata = parquetMetadata(buffer)
  state.schema = parquetSchema(state.metadata)
  state.totalRows = Number(state.metadata.num_rows)
  state.page = 1
  state.tab = 'data'
  renderShell()
  await loadPage()
  render()
}

async function loadPage() {
  if (!state.metadata) return
  state.loading = true
  state.error = ''
  if (state.metadata) renderData()
  const start = (state.page - 1) * state.pageSize
  const end = Math.min(start + state.pageSize, state.totalRows)
  let rows = []
  try {
    await parquetRead({
      file: state.buffer,
      metadata: state.metadata,
      compressors,
      rowFormat: 'object',
      rowStart: start,
      rowEnd: end,
      onComplete: (result) => { rows = result },
    })
    state.rows = rows
  } catch (error) {
    state.error = String(error?.message || error)
    state.rows = []
  }
  state.loading = false
}

function copyRow(index) {
  const row = state.rows[index - ((state.page - 1) * state.pageSize + 1)]
  if (!row) return
  const text = JSON.stringify(row, (_key, value) => typeof value === 'bigint' ? value.toString() : value, 2)
  const overlay = el(`
    <div class="modal-backdrop">
      <div class="modal">
        <h2>Row ${fmtInt(index)}</h2>
        <textarea readonly spellcheck="false">${esc(text)}</textarea>
        <p class="muted">Select all and copy with ⌘C / Ctrl+C.</p>
        <button class="primary" data-close-modal type="button">Close</button>
      </div>
    </div>
  `)
  app().appendChild(overlay)
  const textarea = overlay.querySelector('textarea')
  textarea.focus()
  textarea.select()
}

app().addEventListener('click', async (event) => {
  if (event.target.closest('[data-close-modal]') || event.target.classList?.contains('modal-backdrop')) {
    document.querySelector('.modal-backdrop')?.remove()
    return
  }

  const openBtn = event.target.closest('[data-open-file]')
  if (openBtn) { await openFileFromDialog(); return }

  const tabBtn = event.target.closest('[data-tab]')
  if (tabBtn) { state.tab = tabBtn.dataset.tab; renderTabs(); return }

  const copyBtn = event.target.closest('[data-copy-row]')
  if (copyBtn) { copyRow(Number(copyBtn.dataset.copyRow)); return }

  const cell = event.target.closest('[data-expand-cell]')
  if (cell) { cell.classList.toggle('expanded'); return }

  const navBtn = event.target.closest('[data-page]')
  if (navBtn && state.metadata) {
    const totalPages = Math.max(1, Math.ceil(state.totalRows / state.pageSize))
    const action = navBtn.dataset.page
    const next = action === 'first' ? 1 : action === 'last' ? totalPages : action === 'prev' ? state.page - 1 : state.page + 1
    const clamped = Math.min(totalPages, Math.max(1, next))
    if (clamped !== state.page) { state.page = clamped; await loadPage(); render() }
  }
})

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') document.querySelector('.modal-backdrop')?.remove()
})

app().addEventListener('change', async (event) => {
  if (event.target.id === 'page-size') {
    const firstRow = (state.page - 1) * state.pageSize
    state.pageSize = Number(event.target.value)
    state.page = Math.floor(firstRow / state.pageSize) + 1
    await loadPage()
    render()
  }
})

async function main() {
  renderLanding()
  try {
    const file = await readOpenedFile()
    if (file) await loadFile(file.name, file.bytes)
  } catch (error) {
    renderLanding(`Could not read this file: ${error?.message || error}`)
  }
}

main()
