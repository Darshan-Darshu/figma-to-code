import type { GenerationTask, ProjectSpec, SpecScreen } from './types.js'
import { pascalName, screenComponentFile, screenStyleFile } from './task-graph.js'

export interface KnownFile {
  path: string
  contents: string
  label: string
}

export function knownUiSources(task: GenerationTask, spec: ProjectSpec): KnownFile[] {
  const screen = spec.screens.find((item) => item.id === task.screenId) ?? null
  if (screen && task.checks.some(isLayout)) return screenFiles(screen)
  if (screen && task.checks.some(isNavigate)) return screenFiles(screen)
  if (screen && task.checks.some(isFields)) {
    const path = task.files.find((file) => file.endsWith('.tsx')) ?? ''
    return path ? [{ path, contents: formSource(screen, path), label: 'form fields' }] : []
  }
  if (task.checks.some(isError)) {
    const path = task.files.find((file) => file.endsWith('.tsx')) ?? ''
    return path ? [{ path, contents: errorSource(path), label: 'error frame' }] : []
  }
  if (task.checks.includes('component-file')) {
    const path = task.files.find((file) => file.endsWith('.tsx')) ?? ''
    return path ? [{ path, contents: componentSource(path), label: 'component' }] : []
  }
  return []
}

function isLayout(id: string): boolean {
  return id.endsWith('-layout')
}

function isNavigate(id: string): boolean {
  return id.endsWith('-navigate') || id === 'navigate-success'
}

function isFields(id: string): boolean {
  return id.endsWith('-fields')
}

function isError(id: string): boolean {
  return id.endsWith('-error-frame') || id === 'error-frame'
}

function screenFiles(screen: SpecScreen): KnownFile[] {
  const tsx = screenComponentFile(screen.name)
  const css = screenStyleFile(screen.name)
  const component = `${pascalName(screen.name)}Screen`
  const cssName = `${pascalName(screen.name)}Screen.css`
  const frame = screen.frames.find((item) => item.role === 'default') ?? screen.frames[0]
  const fill = frame?.fill ?? ''
  const classes = (screen.regions ?? []).map((region) => region.className).filter(Boolean)
  const routes = screen.actions.flatMap((action) => action.onSuccess).filter((step) => step.startsWith('navigate ')).map((step) => step.slice('navigate '.length))
  const classAttr = classes.length > 0 ? ` className="${classes.join(' ')}"` : ''
  const lines = [
    `import './${cssName}'`,
    '',
    `export function ${component}() {`,
    '  return (',
    `    <main data-screen="${screen.id}"${classAttr}>`,
    ...screen.visibleText.map((label) => `      ${embed(label.text)}`),
    ...routes.map((route) => `      <a href="${route}">${embed(route)}</a>`),
    '    </main>',
    '  )',
    '}',
    ''
  ]
  const style = fill ? `.screen { background: ${fill}; }\n` : '/* screen */\n'
  return [
    { path: tsx, contents: lines.join('\n'), label: screen.name },
    { path: css, contents: style, label: 'screen style' }
  ]
}

function formSource(screen: SpecScreen, path: string): string {
  const fields = screen.fields.map((field) => {
    const type = field.format && safeAttr(field.format) ? ` type="${field.format}"` : ''
    const required = field.required ? ' required' : ''
    const name = safeAttr(field.name) ? ` name="${field.name}"` : ''
    const note = safeAttr(field.name) ? '' : embed(field.name)
    const format = field.format && !safeAttr(field.format) ? embed(field.format) : ''
    return `      <input${name}${type}${required} />${note}${format}`
  })
  return [
    `export function ${componentName(path)}() {`,
    '  return (',
    '    <form>',
    ...fields,
    '    </form>',
    '  )',
    '}',
    ''
  ].join('\n')
}

function errorSource(path: string): string {
  return `export function ${componentName(path)}() {\n  return <p>error</p>\n}\n`
}

function componentSource(path: string): string {
  const name = componentName(path)
  return `export function ${name}() {\n  return <span>${name}</span>\n}\n`
}

function embed(text: string): string {
  if (!/[{}<>]/.test(text)) return text
  if (!text.includes("'") && !text.includes('\\') && !text.includes('\n')) return `{'${text}'}`
  if (!text.includes('"') && !text.includes('\\') && !text.includes('\n')) return `{"${text}"}`
  if (!text.includes('*/')) return `{/* ${text} */}`
  return `{${JSON.stringify(text)}}`
}

function safeAttr(value: string): boolean {
  return /^[A-Za-z0-9_.:/-]+$/.test(value)
}

function componentName(path: string): string {
  const base = path.split('/').pop()?.replace(/\.[^.]+$/, '') ?? 'Component'
  const name = base.replace(/[^A-Za-z0-9]/g, '')
  return /^[A-Za-z_]/.test(name) ? name : `Component${name}`
}
