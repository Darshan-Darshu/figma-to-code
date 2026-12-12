import path from 'node:path'
import ts from 'typescript-api'
import { compileTemplate, parse as parseSfc } from '@vue/compiler-sfc'
import { parseTemplate } from '@angular/compiler'
import { nextPageFile } from './adapter.js'
import type { PlanMount } from './planning-tools.js'

type Sources = ReadonlyMap<string, string>

function syntax(file: string, text: string): ts.SourceFile {
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
}

function nodes(root: ts.Node, predicate: (node: ts.Node) => boolean): ts.Node[] {
  const found: ts.Node[] = []
  const visit = (node: ts.Node): void => {
    if (predicate(node)) found.push(node)
    ts.forEachChild(node, visit)
  }
  visit(root)
  return found
}

function resolves(from: string, specifier: string, target: string): boolean {
  const base = specifier.startsWith('.') ? path.posix.normalize(path.posix.join(path.posix.dirname(from), specifier))
    : specifier.startsWith('@/') ? specifier.slice(2) : ''
  if (!base) return false
  const stem = (file: string) => file.replace(/\.(?:[cm]?[jt]sx?|vue)$/, '').replace(/\/index$/, '')
  return stem(base) === stem(target) || specifier.startsWith('@/') && stem(`src/${base}`) === stem(target)
}

function imports(file: string, source: ts.SourceFile, target: string): string[] {
  return source.statements.flatMap((statement) => {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier) || !resolves(file, statement.moduleSpecifier.text, target) || statement.importClause?.isTypeOnly) return []
    const clause = statement.importClause
    const names = clause?.name ? [clause.name.text] : []
    if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) names.push(...clause.namedBindings.elements.filter((item) => !item.isTypeOnly).map((item) => item.name.text))
    return names
  })
}

function exported(source: ts.SourceFile, name: string, requireDefault = false): boolean {
  return source.statements.some((statement) => {
    if (ts.isExportAssignment(statement)) return !statement.isExportEquals && (requireDefault || ts.isIdentifier(statement.expression) && statement.expression.text === name)
    if (ts.isExportDeclaration(statement) && statement.exportClause && ts.isNamedExports(statement.exportClause)) return statement.exportClause.elements.some((item) => !item.isTypeOnly && item.name.text === (requireDefault ? 'default' : name))
    const modifiers = ts.canHaveModifiers(statement) ? ts.getModifiers(statement) : undefined
    if (!modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)) return false
    if (modifiers.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword)) return true
    if (requireDefault) return false
    if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name?.text === name) return true
    return ts.isVariableStatement(statement) && statement.declarationList.declarations.some((declaration) => ts.isIdentifier(declaration.name) && declaration.name.text === name)
  })
}

function jsxUses(source: ts.SourceFile, names: string[]): boolean {
  return nodes(source, (node) => (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && names.includes(node.tagName.getText(source))).length > 0
}

function templateNames(value: unknown): Set<string> {
  const names = new Set<string>()
  const visit = (node: unknown): void => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) { node.forEach(visit); return }
    const item = node as Record<string, unknown>
    if (typeof item.tag === 'string') names.add(item.tag)
    if (typeof item.name === 'string' && Array.isArray(item.children)) names.add(item.name)
    for (const key of ['children', 'branches', 'cases', 'empty', 'placeholder', 'loading', 'error']) visit(item[key])
  }
  visit(value)
  return names
}

function kebab(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase()
}

function vueUses(file: string, text: string, target: string): boolean {
  const parsed = parseSfc(text, { filename: file })
  if (parsed.errors.length || !parsed.descriptor.template || parsed.descriptor.template.src) return false
  const script = `${parsed.descriptor.script?.content ?? ''}\n${parsed.descriptor.scriptSetup?.content ?? ''}`
  const names = imports(file, syntax(file, script), target)
  let registeredNames = names
  if (!parsed.descriptor.scriptSetup) {
    const source = syntax(file, script)
    const assignment = source.statements.find(ts.isExportAssignment)
    const value = assignment?.expression
    const options = value && ts.isObjectLiteralExpression(value) ? value : value && ts.isCallExpression(value) && value.arguments[0] && ts.isObjectLiteralExpression(value.arguments[0]) ? value.arguments[0] : undefined
    const components = options && property(options, 'components')
    registeredNames = components && ts.isObjectLiteralExpression(components) ? components.properties.flatMap((entry) => {
      if (ts.isShorthandPropertyAssignment(entry) && names.includes(entry.name.text)) return [entry.name.text]
      if (ts.isPropertyAssignment(entry) && ts.isIdentifier(entry.initializer) && names.includes(entry.initializer.text) && (ts.isIdentifier(entry.name) || ts.isStringLiteral(entry.name))) return [entry.name.text]
      return []
    }) : []
  }
  const compiled = compileTemplate({ source: parsed.descriptor.template.content, filename: file, id: file })
  if (compiled.errors.length || !compiled.ast) return false
  const tags = templateNames(compiled.ast)
  return registeredNames.some((name) => tags.has(name) || tags.has(kebab(name)))
}

function property(object: ts.ObjectLiteralExpression, name: string): ts.Expression | undefined {
  const entry = object.properties.find((item) => (ts.isPropertyAssignment(item) || ts.isShorthandPropertyAssignment(item)) && (ts.isIdentifier(item.name) || ts.isStringLiteral(item.name)) && item.name.text === name)
  return entry && ts.isPropertyAssignment(entry) ? entry.initializer : entry && ts.isShorthandPropertyAssignment(entry) ? entry.name : undefined
}

function packageImports(source: ts.SourceFile, moduleName: string, exportedName: string): string[] {
  return source.statements.flatMap((statement) => {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier) || statement.moduleSpecifier.text !== moduleName || statement.importClause?.isTypeOnly) return []
    const bindings = statement.importClause?.namedBindings
    return bindings && ts.isNamedImports(bindings) ? bindings.elements.filter((item) => !item.isTypeOnly && (item.propertyName?.text ?? item.name.text) === exportedName).map((item) => item.name.text) : []
  })
}

function angularMetadata(source: ts.SourceFile, name?: string): ts.ObjectLiteralExpression | undefined {
  const componentNames = packageImports(source, '@angular/core', 'Component')
  for (const declaration of source.statements.filter(ts.isClassDeclaration)) {
    if (name && declaration.name?.text !== name) continue
    for (const decorator of ts.getDecorators(declaration) ?? []) {
      const call = decorator.expression
      if (ts.isCallExpression(call) && ts.isIdentifier(call.expression) && componentNames.includes(call.expression.text) && call.arguments[0] && ts.isObjectLiteralExpression(call.arguments[0])) return call.arguments[0]
    }
  }
  return undefined
}

function angularTemplate(file: string, metadata: ts.ObjectLiteralExpression, files: Sources): Set<string> {
  const inline = property(metadata, 'template')
  const url = property(metadata, 'templateUrl')
  const text = inline && ts.isStringLiteralLike(inline) ? inline.text : url && ts.isStringLiteralLike(url) ? files.get(path.posix.normalize(path.posix.join(path.posix.dirname(file), url.text))) : undefined
  if (text === undefined) return new Set()
  const parsed = parseTemplate(text, file)
  return parsed.errors?.length ? new Set() : templateNames(parsed.nodes)
}

function angularUses(file: string, text: string, target: string, files: Sources): boolean {
  const source = syntax(file, text)
  const targetSource = syntax(target, files.get(target) ?? '')
  const targetMetadata = angularMetadata(targetSource)
  const metadata = angularMetadata(source)
  const selector = targetMetadata && property(targetMetadata, 'selector')
  const included = metadata && property(metadata, 'imports')
  if (!metadata || !selector || !ts.isStringLiteralLike(selector) || !included) return false
  const locals = imports(file, source, target)
  const registered = nodes(included, (node) => ts.isIdentifier(node) && locals.includes(node.text)).length > 0
  return registered && angularTemplate(file, metadata, files).has(selector.text)
}

function angularRoute(mount: PlanMount, files: Sources): boolean {
  const shell = syntax(mount.shell, files.get(mount.shell) ?? '')
  const metadata = angularMetadata(shell)
  if (!metadata || !angularTemplate(mount.shell, metadata, files).has('router-outlet')) return false
  const componentImports = property(metadata, 'imports')
  const outlets = packageImports(shell, '@angular/router', 'RouterOutlet')
  if (!componentImports || !nodes(componentImports, (node) => ts.isIdentifier(node) && outlets.includes(node.text)).length) return false
  for (const [providerFile, text] of files) {
    const provider = syntax(providerFile, text)
    const providers = packageImports(provider, '@angular/router', 'provideRouter')
    const calls = nodes(provider, (node) => ts.isCallExpression(node) && ts.isIdentifier(node.expression) && providers.includes(node.expression.text)) as ts.CallExpression[]
    for (const call of calls) {
      const bootstrapped = [...files].some(([file, sourceText]) => {
        const source = syntax(file, sourceText)
        const bootstrapNames = packageImports(source, '@angular/platform-browser', 'bootstrapApplication')
        const rootNames = imports(file, source, mount.shell)
        const configNames = imports(file, source, providerFile)
        return nodes(source, (node) => {
          if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression) || !bootstrapNames.includes(node.expression.text)) return false
          const [root, config] = node.arguments
          if (!root || !ts.isIdentifier(root) || !rootNames.includes(root.text) || !config) return false
          if (file === providerFile && nodes(config, (item) => item.pos === call.pos && item.end === call.end).length) return true
          if (!ts.isIdentifier(config)) return false
          const declaration = nodes(provider, (item) => ts.isVariableDeclaration(item) && ts.isIdentifier(item.name) && item.name.text === config.text)[0] as ts.VariableDeclaration | undefined
          return !!declaration?.initializer && (file === providerFile || configNames.includes(config.text)) && nodes(declaration.initializer, (item) => item === call).length > 0
        }).length > 0
      })
      if (!bootstrapped) continue
      const argument = call.arguments[0]
      if (!argument) continue
      let routeFile = providerFile
      let routeSource = provider
      let routeValue: ts.Node = argument
      if (ts.isIdentifier(argument)) {
        const imported = [...files.keys()].find((file) => imports(providerFile, provider, file).includes(argument.text))
        if (imported) { routeFile = imported; routeSource = syntax(imported, files.get(imported)!) }
        const declaration = nodes(routeSource, (node) => ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === argument.text)[0] as ts.VariableDeclaration | undefined
        if (!declaration?.initializer) continue
        routeValue = declaration.initializer
      }
      const locals = imports(routeFile, routeSource, mount.file)
      const visit = (node: ts.Node, prefix: string): boolean => {
        if (ts.isArrayLiteralExpression(node)) return node.elements.some((element) => visit(element, prefix))
        if (!ts.isObjectLiteralExpression(node)) return false
        const segment = property(node, 'path')
        const route = [prefix, segment && ts.isStringLiteralLike(segment) ? segment.text : ''].filter(Boolean).join('/')
        const target = property(node, 'component')
        const lazy = property(node, 'loadComponent')
        const direct = target && ts.isIdentifier(target) && locals.includes(target.text)
        const lazyTarget = lazy && nodes(lazy, (item) => {
          if (!ts.isCallExpression(item) || !ts.isPropertyAccessExpression(item.expression) || item.expression.name.text !== 'then') return false
          const imported = item.expression.expression
          const callback = item.arguments[0]
          if (!ts.isCallExpression(imported) || imported.expression.kind !== ts.SyntaxKind.ImportKeyword || !imported.arguments[0] || !ts.isStringLiteralLike(imported.arguments[0]) || !resolves(routeFile, imported.arguments[0].text, mount.file) || !callback || !ts.isArrowFunction(callback)) return false
          const parameter = callback.parameters[0]?.name
          if (!parameter || !ts.isIdentifier(parameter)) return false
          const results = ts.isBlock(callback.body) ? nodes(callback.body, ts.isReturnStatement).map((node) => (node as ts.ReturnStatement).expression) : [callback.body]
          return results.some((result) => result && ts.isPropertyAccessExpression(result) && ts.isIdentifier(result.expression) && result.expression.text === parameter.text && result.name.text === mount.component)
        }).length > 0
        if (`/${route}` === mount.route && (direct || lazyTarget)) return true
        const children = property(node, 'children')
        return !!children && visit(children, route)
      }
      if (visit(routeValue, '')) return true
    }
  }
  return false
}

function nextRoute(mount: PlanMount, files: Sources): boolean {
  const actual = mount.file.replace(/^src\//, '').split('/').filter((segment) => !/^\(.+\)$/.test(segment)).join('/')
  if (actual !== nextPageFile('Screen', mount.route) || !exported(syntax(mount.file, files.get(mount.file) ?? ''), mount.component, true)) return false
  const app = mount.file.startsWith('src/') ? 'src/app' : 'app'
  if (!files.has(`${app}/layout.tsx`) || !files.has(mount.shell)) return false
  const layouts = [...files.keys()].filter((file) => file.endsWith('/layout.tsx') && mount.file.startsWith(`${path.posix.dirname(file)}/`))
  if (!layouts.includes(mount.shell)) return false
  return layouts.every((file) => {
    const source = syntax(file, files.get(file)!)
    return exported(source, '', true) && nodes(source, (node) => ts.isJsxExpression(node) && !!node.expression && (ts.isIdentifier(node.expression) && node.expression.text === 'children' || ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'children')).length > 0
  })
}

export function verifyFrameworkMount(framework: string, mount: PlanMount, files: Sources): string | null {
  const source = files.get(mount.file)
  if (!source?.trim()) return `The declared screen source ${mount.file} is missing or empty.`
  if (!files.get(mount.shell)?.trim()) return `The shell ${mount.shell} is missing or empty.`
  if (framework === 'next') return nextRoute(mount, files) ? null : `The Next.js page ${mount.file} must match route ${mount.route}, have a default export, and render through its declared App Router layouts and children.`
  if (framework === 'angular') {
    if (!angularMetadata(syntax(mount.file, source), mount.component)) return `${mount.component} is not a declared Angular component in ${mount.file}.`
    if (angularRoute(mount, files) && exported(syntax(mount.file, source), mount.component)) return null
  }
  if (framework === 'vue') {
    const parsed = parseSfc(source, { filename: mount.file })
    if (parsed.errors.length || !parsed.descriptor.template) return `The declared Vue screen ${mount.file} is not a valid single-file component.`
  } else if (!exported(syntax(mount.file, source), mount.component)) return `${mount.component} is not exported by the declared screen source ${mount.file}.`
  const visited = new Set<string>()
  const connected = (target: string): boolean => {
    if (target === mount.shell) return true
    if (visited.has(target)) return false
    visited.add(target)
    for (const [file, text] of files) {
      if (file === target || /\.(test|spec)\.[jt]sx?$/.test(file)) continue
      const uses = framework === 'vue' ? file.endsWith('.vue') && vueUses(file, text, target)
        : framework === 'angular' ? angularUses(file, text, target, files)
          : jsxUses(syntax(file, text), imports(file, syntax(file, text), target))
      if (uses && connected(file)) return true
    }
    return false
  }
  return connected(mount.file) ? null : `The shell ${mount.shell} does not mount ${mount.component} from ${mount.file} through approved ${framework} composition or routing.`
}