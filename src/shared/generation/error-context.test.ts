import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { errorLocations, formatExcerpt, missedPatchExcerpt, prependExcerpts, sourceWindow } from './error-context.ts'

describe('error context', () => {
  it('shows the real closing bracket when a patch misses by one character', () => {
    const file = [
      'const Dashboard = () => {',
      '  {',
      "    id: '2'",
      '  ]',
      '',
      'const Dashboard = () => {'
    ].join('\n')
    const snippet = file.replace('  ]', '  }')
    const excerpt = missedPatchExcerpt('src/components/screens/Screen01RegionDashboardV1.tsx', file, snippet)
    assert.match(excerpt, /src\/components\/screens\/Screen01RegionDashboardV1\.tsx/)
    assert.match(excerpt, /\]/)
    assert.equal(excerpt.includes('  }'), false)
  })

  it('keeps the first three error locations and ignores a fourth', () => {
    const log = [
      "src/A.tsx(10,1): error TS1005: ';' expected.",
      "src/A.tsx(10,1): error TS1005: ';' expected.",
      "src/B.tsx(3,1): error TS1005: ';' expected.",
      'src/C.tsx(2,1): error TS1128: Declaration or statement expected.',
      "src/D.tsx(1,1): error TS1005: ';' expected."
    ].join('\n')
    const locations = errorLocations(log)
    assert.deepEqual(locations, [
      { path: 'src/A.tsx', line: 10 },
      { path: 'src/B.tsx', line: 3 },
      { path: 'src/C.tsx', line: 2 }
    ])
    const file = Array.from({ length: 40 }, (_, index) => `line ${index + 1}`).join('\n')
    const excerpts = locations.map((location) => formatExcerpt(location.path, sourceWindow(file, location.line)))
    const text = prependExcerpts(log, excerpts)
    assert.match(text, /src\/A\.tsx lines 1-18:/)
    assert.match(text, /line 1/)
    assert.match(text, /line 18/)
    assert.equal(text.includes('src/D.tsx lines'), false)
    assert.ok(text.indexOf('src/A.tsx lines') < text.indexOf('src/D.tsx(1,1)'))
  })
})
