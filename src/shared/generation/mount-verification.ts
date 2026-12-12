import path from 'node:path'
import ts from 'typescript-api'
import { compileScript, compileTemplate, parse as parseSfc } from '@vue/compiler-sfc'
import { parseTemplate, TmplAstElement, TmplAstTemplate } from '@angular/compiler'
import { normalizeFramework } from './adapter.js'
import { readTodoMount, type CursorTodo, type PlanArchitecture } from './planning-tools.js'

type ReadSource = (file: string) => Promise<string | null>
type Mount = { component: string; file: string; shell: string; route?: string }

function syntax(file: string, text: string): ts.SourceFile {
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, /\.[jt]sx$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
}

function visit(node: ts.Node, predicate: (node: ts.Node) => boolean): boolean {
  return predicate(node) || !!ts.forEachChild(node, (child) => visit(child, predicate) || undefined)
}

function resolves(consumer: string, specifier: string, target: string): boolean {
  const base = specifier.startsWith('.') ? path.posix.normalize(path.posix.join(path.posix.dirname(consumer), specifier)) : specifier.startsWith('@/') ? (target.startsWith('src/') ? 'src/' : '') + specifier.slice(2) : ''
  return !!base && [base, ...['.ts', '.tsx', '.js', '.jsx', '.vue', '/index.ts', '/index.tsx'].map((suffix) => base + suffix)].includes(target)
}

function importedName(source: ts.SourceFile, consumer: string, mount: Mount): string | null {
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier) || !resolves(consumer, statement.moduleSpecifier.text, mount.file) || statement.importClause?.isTypeOnly) continue
    const clause = statement.importClause
    if (clause?.name) return clause.name.text
    if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) {
      const entry = clause.namedBindings.elements.find((item) => !item.isTypeOnly && (mount.component === '*' || (item.propertyName ?? item.name).text === mount.component))
      if (entry) return entry.name.text
    }
  }
  return null
}

function exported(source: ts.SourceFile, name: string, allowDefault = false): boolean {
  return source.statements.some((statement) => {
    if (ts.isExportAssignment(statement)) return allowDefault || ts.isIdentifier(statement.expression) && statement.expression.text === name
    if (ts.isExportDeclaration(statement) && statement.exportClause && ts.isNamedExports(statement.exportClause)) return statement.exportClause.elements.some((entry) => entry.name.text === name || allowDefault && entry.name.text === 'default')
    if (!ts.canHaveModifiers(statement)) return false
    const modifiers = ts.getModifiers(statement) ?? []
    if (!modifiers.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)) return false
    if (allowDefault && modifiers.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword)) return true
    if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) return statement.name?.text === name
    return ts.isVariableStatement(statement) && statement.declarationList.declarations.some((declaration) => ts.isIdentifier(declaration.name) && declaration.name.text === name)
  })
}

function jsxRenders(source: ts.SourceFile, name: string): boolean {
  return visit(source, (node) => (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) && node.tagName.getText(source) === name)
}

function objectProperty(object: ts.ObjectLiteralExpression, name: string): ts.Expression | null {
  const property = object.properties.find((entry) => ts.isPropertyAssignment(entry) && (ts.isIdentifier(entry.name) || ts.isStringLiteral(entry.name)) && entry.name.text === name)
  return property && ts.isPropertyAssignment(property) ? property.initializer : null
}

function componentMetadata(source: ts.SourceFile): ts.ObjectLiteralExpression | null {
  for (const statement of source.statements) {
    if (!ts.isClassDeclaration(statement)) continue
    for (const decorator of ts.getDecorators(statement) ?? []) {
      const expression = decorator.expression
      if (ts.isCallExpression(expression) && expression.expression.getText(source) === 'Component' && expression.arguments[0] && ts.isObjectLiteralExpression(expression.arguments[0])) return expression.arguments[0]
    }
  }
  return null
}

function literal(value: ts.Expression | null): string | null {
  return value && (ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value)) ? value.text : null
}

async function angularTemplate(file: string, source: ts.SourceFile, read: ReadSource): Promise<string | null> {
  const metadata = componentMetadata(source)
  if (!metadata) return null
  const inline = literal(objectProperty(metadata, 'template'))
  if (inline !== null) return inline
  const url = literal(objectProperty(metadata, 'templateUrl'))
  return url ? read(path.posix.normalize(path.posix.join(path.posix.dirname(file), url))) : null
}

function angularTags(template: string): Set<string> {
  const parsed = parseTemplate(template, 'component.html')
  if (parsed.errors?.length) throw new Error('Angular template could not be parsed.')
  const tags = new Set<string>()
  const collect = (nodes: typeof parsed.nodes) => {
    for (const node of nodes) {
      if (node instanceof TmplAstElement) tags.add(node.name)
      if (node instanceof TmplAstElement || node instanceof TmplAstTemplate) collect(node.children)
    }
  }
  collect(parsed.nodes)
  return tags
}

async function angularModules(read: ReadSource): Promise<Map<string, ts.SourceFile>> {
  const modules = new Map<string, ts.SourceFile>()
  const pending = ['src/main.ts']
  while (pending.length) {
    const file = pending.shift()!
    if (modules.has(file)) continue
    if (modules.size >= 128) throw new Error('Angular mount import graph exceeds 128 modules.')
    const text = await read(file)
    if (text === null) continue
    const source = syntax(file, text)
    modules.set(file, source)
    const specifiers: string[] = []
    for (const statement of source.statements) {
      if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier) || statement.importClause?.isTypeOnly) continue
      const clause = statement.importClause
      const names = [clause?.name?.text, ...(clause?.namedBindings && ts.isNamedImports(clause.namedBindings) ? clause.namedBindings.elements.map((entry) => entry.name.text) : [])].filter(Boolean)
      const used = source.statements.filter((entry) => !ts.isImportDeclaration(entry)).some((entry) => visit(entry, (node) => ts.isIdentifier(node) && names.includes(node.text)))
      if (used) specifiers.push(statement.moduleSpecifier.text)
    }
    visit(source, (node) => {
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) specifiers.push(node.arguments[0].text)
      return false
    })
    for (const specifier of specifiers.filter((entry) => entry.startsWith('.'))) {
      const base = path.posix.normalize(path.posix.join(path.posix.dirname(file), specifier))
      for (const candidate of [base, base + '.ts', base + '/index.ts']) if (!modules.has(candidate) && await read(candidate) !== null) { pending.push(candidate); break }
    }
  }
  return modules
}

async function angularRoute(mount: Mount, read: ReadSource): Promise<boolean> {
  const modules = await angularModules(read)
  const template = await read(mount.shell)
  const shell = template === null ? null : syntax(mount.shell, template)
  const html = shell ? await angularTemplate(mount.shell, shell, read) : null
  if (!shell || html === null || !angularTags(html).has('router-outlet')) return false
  const metadata = componentMetadata(shell)
  const imports = metadata && objectProperty(metadata, 'imports')
  if (!imports || !visit(imports, (node) => ts.isIdentifier(node) && node.text === 'RouterOutlet')) return false
  if (![...modules.values()].some((source) => visit(source, (node) => ts.isCallExpression(node) && node.expression.getText(source) === 'provideRouter' && node.arguments.length > 0))) return false
  const normalize = (route: string) => route.replace(/^\/+|\/+$/g, '')
  for (const [file, source] of modules) {
    let matched = false
    const walk = (node: ts.Node, prefix: string) => {
      if (ts.isObjectLiteralExpression(node)) {
        const segment = literal(objectProperty(node, 'path'))
        if (segment !== null) {
          const route = [prefix, segment].filter(Boolean).join('/')
          const target = objectProperty(node, 'component')
          const local = importedName(source, file, mount)
          const lazy = objectProperty(node, 'loadComponent')
          const lazyTarget = lazy && visit(lazy, (child) => ts.isCallExpression(child) && child.expression.kind === ts.SyntaxKind.ImportKeyword && !!child.arguments[0] && ts.isStringLiteral(child.arguments[0]) && resolves(file, child.arguments[0].text, mount.file)) && visit(lazy, (child) => ts.isPropertyAccessExpression(child) && child.name.text === mount.component)
          if (normalize(route) === normalize(mount.route ?? '/') && (local && target && ts.isIdentifier(target) && target.text === local || lazyTarget)) matched = true
          const children = objectProperty(node, 'children')
          if (children) walk(children, route)
          return
        }
      }
      ts.forEachChild(node, (child) => { walk(child, prefix) })
    }
    walk(source, '')
    if (matched) return true
  }
  return false
}

async function verifyEdge(framework: string, mount: Mount, read: ReadSource): Promise<string | null> {
  const body = await read(mount.file)
  const consumer = mount.file === mount.shell ? body : await read(mount.shell)
  if (body === null || consumer === null) return `Mount source or consumer is missing: ${mount.file} -> ${mount.shell}.`
  if (framework === 'vue') {
    const target = parseSfc(body, { filename: mount.file })
    const parent = parseSfc(consumer, { filename: mount.shell })
    if (target.errors.length || parent.errors.length || !target.descriptor.template || !parent.descriptor.template) return `Invalid Vue SFC mount: ${mount.file}.`
    if (mount.file === mount.shell) return null
    const descriptor = parent.descriptor
    const script = descriptor.scriptSetup ? compileScript(descriptor, { id: mount.shell }).content : descriptor.script?.content ?? ''
    const parsed = syntax(mount.shell + '.ts', script)
    const local = importedName(parsed, mount.shell, mount)
    if (!local) return `${mount.shell} does not import ${mount.file}.`
    if (!descriptor.scriptSetup && !visit(parsed, (node) => ts.isPropertyAssignment(node) && node.name.getText(parsed) === 'components' && visit(node.initializer, (child) => ts.isIdentifier(child) && child.text === local))) return `${mount.shell} does not register ${local}.`
    const result = compileTemplate({ source: descriptor.template!.content, filename: mount.shell, id: mount.shell })
    if (result.errors.length) return `Invalid Vue template in ${mount.shell}.`
    const tags = new Set<string>()
    const collect = (node: { type: number; tag?: string; children?: unknown[] }) => {
      if (node.type === 1 && node.tag) tags.add(node.tag)
      for (const child of node.children ?? []) if (child && typeof child === 'object' && 'type' in child) collect(child as Parameters<typeof collect>[0])
    }
    if (result.ast) collect(result.ast)
    const kebab = local.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase()
    return tags.has(local) || tags.has(kebab) ? null : `${mount.shell} imports but does not render ${local}.`
  }
  const source = syntax(mount.file, body)
  const parent = syntax(mount.shell, consumer)
  if (framework === 'next' && /(?:^|\/)page\.[jt]sx$/.test(mount.file)) {
    if (!exported(source, mount.component, true)) return `${mount.file} needs a default route-page export.`
    const parts = mount.file.replace(/^(?:src\/)?app\//, '').split('/').slice(0, -1)
    const actualRoute = '/' + parts.filter((part) => !/^\(.+\)$/.test(part)).join('/')
    const normalizeRoute = (route: string) => route.replace(/:([A-Za-z0-9_]+)/g, '[$1]').replace(/\/$/, '') || '/'
    if (mount.route && normalizeRoute(mount.route) !== normalizeRoute(actualRoute)) return `${mount.file} does not own route ${mount.route}.`
    const root = mount.file.startsWith('src/') ? 'src/app' : 'app'
    for (let count = 0; count <= parts.length; count += 1) {
      const layoutFile = [root, ...parts.slice(0, count), 'layout.tsx'].join('/')
      const text = layoutFile === mount.shell ? consumer : await read(layoutFile)
      if (text === null) { if (count === 0) return `Next.js root layout is missing: ${layoutFile}.`; continue }
      const layout = syntax(layoutFile, text)
      if (!exported(layout, 'default', true) || !visit(layout, (node) => ts.isJsxExpression(node) && !!node.expression && ts.isIdentifier(node.expression) && node.expression.text === 'children')) return `${layoutFile} must default-export a layout that renders children.`
    }
    return null
  }
  if (!exported(source, mount.component)) return `${mount.component} is not exported by its declared source ${mount.file}.`
  if (framework === 'angular') {
    const metadata = componentMetadata(source)
    if (!metadata) return `${mount.file} needs Angular component metadata.`
    const selector = literal(objectProperty(metadata, 'selector'))
    if (mount.file === mount.shell) return null
    const template = await angularTemplate(mount.shell, parent, read)
    const local = importedName(parent, mount.shell, mount)
    const imports = componentMetadata(parent)
    const declared = imports && objectProperty(imports, 'imports')
    if (selector && template !== null && local && declared && visit(declared, (node) => ts.isIdentifier(node) && node.text === local) && angularTags(template).has(selector)) return null
    if (mount.route !== undefined && await angularRoute(mount, read)) return null
    return `${mount.shell} must import and render Angular selector ${selector ?? mount.component}, or declare a connected route with RouterOutlet.`
  }
  const local = mount.file === mount.shell ? mount.component : importedName(parent, mount.shell, mount)
  return local && jsxRenders(parent, local) ? null : `${mount.shell} does not import and render ${mount.component} from ${mount.file}.`
}

export async function verifyApplicationMounts(framework: string, architecture: PlanArchitecture, todos: CursorTodo[], load: ReadSource): Promise<string | null> {
  const selected = normalizeFramework(framework)
  if (!selected) return `Unsupported mount-verification framework: ${framework}.`
  let total = 0
  const cache = new Map<string, string | null>()
  const read: ReadSource = async (file) => {
    if (path.posix.isAbsolute(file) || file.split('/').includes('..') || file.includes('\\')) throw new Error(`Rejected mount path ${file}.`)
    if (cache.has(file)) return cache.get(file)!
    const text = await load(file)
    total += text?.length ?? 0
    if (total > 2_000_000) throw new Error('Mount verification source envelope exceeds 2000000 characters.')
    cache.set(file, text)
    return text
  }
  try {
    const edges: Mount[] = [...architecture.mounts]
    if (architecture.contractVersion === 2) for (const todo of todos) {
      const edge = readTodoMount(todo.mount)
      if (edge && !edges.some((entry) => entry.file === edge.file && entry.shell === edge.shell && entry.component === edge.component)) edges.push(edge)
    }
    for (const edge of edges) {
      const issue = await verifyEdge(selected, edge, read)
      if (issue) return issue
    }
    if (selected === 'angular' && edges.length) {
      const main = await read('src/main.ts')
      if (main === null) return 'Angular bootstrap source src/main.ts is missing.'
      const source = syntax('src/main.ts', main)
      const rootMount = { component: '*', file: architecture.shell, shell: 'src/main.ts' }
      const root = importedName(source, 'src/main.ts', rootMount)
      if (!root || !visit(source, (node) => ts.isCallExpression(node) && node.expression.getText(source) === 'bootstrapApplication' && !!node.arguments[0] && ts.isIdentifier(node.arguments[0]) && node.arguments[0].text === root)) return `src/main.ts must bootstrap the declared Angular shell ${architecture.shell}.`
    }
    return null
  } catch (error) { return `Mount verification failed: ${error instanceof Error ? error.message : String(error)}` }
}