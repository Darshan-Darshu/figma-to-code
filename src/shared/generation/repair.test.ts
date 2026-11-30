import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { repairAppRoutes, repairKnownIssues, repairMissingControl } from './repair.ts'

const screen = [
  "import { useQuery } from '@tanstack/react-query';",
  "import getPage from '../../lib/api/page';",
  '',
  'const Screen02Screen = () => {',
  '  const { data, error } = useQuery([\'page\'], getPage);',
  '  return <div data-screen="screen-47jzsk4m">{String(data)}{error?.message}</div>',
  '}',
  ''
].join('\n')

describe('repairKnownIssues', () => {
  it('rewrites a positional useQuery call when queryKey is missing', () => {
    const diagnostic = "Property 'queryKey' is missing in type 'string[]' but required in type 'UseQueryOptions'."
    const repaired = repairKnownIssues(screen, diagnostic)
    assert.match(repaired ?? '', /useQuery\(\{ queryKey: \['page'\], queryFn: getPage \}\)/)
  })

  it('removes an unused React import that fails the project check', () => {
    const source = "import React from 'react';\nimport getPage from '../../lib/api/page';\nexport default function Screen() { return <div data-screen=\"screen\" /> }\n"
    const diagnostic = "src/components/screens/Screen02Screen.tsx(1,8): error TS6133: 'React' is declared but its value is never read."
    const repaired = repairKnownIssues(source, diagnostic)
    assert.equal(repaired?.includes("import React"), false)
    assert.match(repaired ?? '', /import getPage/)
  })

  it('rewrites a missing named import to the exported function', () => {
    const source = [
      "import { useQuery } from '@tanstack/react-query';",
      "import { fetchPage } from '../../lib/api/page';",
      "const { data } = useQuery(['page'], fetchPage);"
    ].join('\n')
    const diagnostic = `Module '"../../lib/api/page"' has no exported member 'fetchPage'.`
    const modules = new Map([['../../lib/api/page', "export function getPage(): Promise<Response> {\n  return fetch('/page', { method: 'GET' })\n}\n"]])
    const repaired = repairKnownIssues(source, diagnostic, modules)
    assert.match(repaired ?? '', /import \{ getPage \} from '\.\.\/\.\.\/lib\/api\/page'/)
    assert.match(repaired ?? '', /useQuery\(\{ queryKey: \['page'\], queryFn: getPage \}\)/)
    assert.equal(repaired?.includes('fetchPage'), false)
  })

  it('drops an unused query binding and keeps the call', () => {
    const source = [
      "import { useQuery } from '@tanstack/react-query';",
      "import { getPage } from '../../lib/api/page';",
      'const Screen02Screen = () => {',
      "  const { data } = useQuery({ queryKey: ['page'], queryFn: getPage });",
      '  return <div data-screen="screen-47jzsk4m"></div>',
      '}',
      ''
    ].join('\n')
    const diagnostic = "src/components/screens/Screen02Screen.tsx:4:11: error TS6133: 'data' is declared but its value is never read."
    const repaired = repairKnownIssues(source, diagnostic) ?? ''
    assert.match(repaired, /useQuery\(\{ queryKey: \['page'\], queryFn: getPage \}\)/)
    assert.equal(repaired.includes('const { data }'), false)
    assert.match(repaired, /data-screen="screen-47jzsk4m"/)
  })

  it('adds the button named by a click timeout', () => {
    const source = '<main data-screen="screen-login">Email</main>\n'
    const screen = { id: 'screen-login', name: 'Login', route: '/login', frames: [], fields: [], queries: [], actions: [{ id: 'agent-2-1-login', name: 'Get template', event: 'click', call: null, onSuccess: [], onFailure: [] }], visibleText: [] }
    const repaired = repairMissingControl(source, 'page.click: Timeout 15000ms exceeded. Selector [data-action="agent-2-1-login"].', screen)
    assert.match(repaired ?? '', /<button type="button" data-action="agent-2-1-login">Get template<\/button>/)
    assert.match(repaired ?? '', /Email/)
    assert.match(repaired ?? '', /<\/main>/)
  })

  it('adds the input named by a fill timeout', () => {
    const source = '<main data-screen="screen-login"></main>\n'
    const screen = { id: 'screen-login', name: 'Login', route: '/login', frames: [], fields: [{ nodeId: '2:2', name: 'email', label: 'Email', path: 'email', required: true, format: 'email' }], queries: [], actions: [], visibleText: [] }
    const repaired = repairMissingControl(source, 'page.fill: Timeout 15000ms exceeded. Selector [data-field="email"].', screen)
    assert.match(repaired ?? '', /<input data-field="email" name="email" \/>/)
  })

  it('routes each screen when the page is still the starter app', () => {
    const app = 'export default function App(){ return <h1>Get started</h1> }\n'
    const repaired = repairAppRoutes(app, [
      { route: '/route-01', component: 'Screen01Screen', file: 'src/components/screens/Screen01Screen.tsx', source: "import { useQuery } from '@tanstack/react-query'\nexport function Screen01Screen(){ useQuery({ queryKey: ['page'], queryFn: () => fetch('/page') }); return <div data-screen=\"screen-4kmo9bul\"></div> }\n" },
      { route: '/route-02', component: 'Screen02Screen', file: 'src/components/screens/Screen02Screen.tsx', source: 'const Screen02Screen = () => null\nexport default Screen02Screen\n' }
    ])
    assert.match(repaired ?? '', /import \{ Screen01Screen \} from '\.\/components\/screens\/Screen01Screen'/)
    assert.match(repaired ?? '', /import Screen02Screen from '\.\/components\/screens\/Screen02Screen'/)
    assert.match(repaired ?? '', /<Route path="\/route-01" element=\{<Screen01Screen \/>\} \/>/)
    assert.match(repaired ?? '', /<Route path="\/route-02" element=\{<Screen02Screen \/>\} \/>/)
    assert.match(repaired ?? '', /QueryClientProvider/)
  })

  it('leaves an app that already renders the screen route', () => {
    const app = "import { Screen01Screen } from './components/screens/Screen01Screen'\nexport default function App(){ return <Routes><Route path=\"/route-01\" element={<Screen01Screen />} /></Routes> }\n"
    assert.equal(repairAppRoutes(app, [
      { route: '/route-01', component: 'Screen01Screen', file: 'src/components/screens/Screen01Screen.tsx', source: 'export function Screen01Screen(){ return null }\n' }
    ]), null)
  })

  it('rewrites an import to the suggested export', () => {
    const source = "import { fetchPage } from '../../lib/api/page';\n"
    const diagnostic = `Module '"./page"' has no exported member 'fetchPage'. Did you mean to use 'import getPage from "../../lib/api/page"' instead?`
    const repaired = repairKnownIssues(source, diagnostic)
    assert.equal(repaired, 'import getPage from "../../lib/api/page";\n')
  })
})
