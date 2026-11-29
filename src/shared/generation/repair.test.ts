import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { repairKnownIssues } from './repair.ts'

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

  it('rewrites an import to the suggested export', () => {
    const source = "import { fetchPage } from '../../lib/api/page';\n"
    const diagnostic = `Module '"./page"' has no exported member 'fetchPage'. Did you mean to use 'import getPage from "../../lib/api/page"' instead?`
    const repaired = repairKnownIssues(source, diagnostic)
    assert.equal(repaired, 'import getPage from "../../lib/api/page";\n')
  })
})
