const assert = require('node:assert/strict')
const { describe, it } = require('node:test')
const { emptyBugs } = require('./bug-model')
const { renderBugs } = require('./bug-view')

function bugs(overrides) {
  return { ...emptyBugs(), ...overrides }
}

describe('bug view', () => {
  it('asks for a Jira link and has no paste controls', () => {
    const html = renderBugs(emptyBugs())
    assert.match(html, /id="bug-link"/)
    assert.match(html, /id="bug-load"/)
    assert.match(html, /Enter a Jira link/)
    assert.doesNotMatch(html, /id="bug-paste"/)
    assert.doesNotMatch(html, /id="bug-add-paste"/)
    assert.doesNotMatch(html, /id="bug-add-file"/)
    assert.doesNotMatch(html, /Add a Jira epic link and the documents that describe the bugs/)
    assert.doesNotMatch(html, /Analysis and fixes are not part of this view yet/)
  })

  it('shows an epic’s status filters and stories', () => {
    const html = renderBugs(bugs({ link: 'EPIC-1', resolved: 'EPIC-1', filter: 'All' }))
    for (const status of ['All', 'To Do', 'In Development', 'In Testing', 'Done']) assert.match(html, new RegExp(`data-filter="${status}"`))
    for (const key of ['SHOP-1', 'SHOP-2', 'SHOP-3', 'SHOP-4']) assert.match(html, new RegExp(`data-select="${key}"`))
    assert.doesNotMatch(html, /id="bug-plan"/)
  })

  it('shows one story without filters, and hides the plan button when the filter excludes it', () => {
    const story = renderBugs(bugs({ link: 'https://example.atlassian.net/browse/SHOP-2', resolved: 'SHOP-2', selectedKeys: ['SHOP-2'], focusedKey: 'SHOP-2' }))
    assert.match(story, /id="bug-plan"/)
    assert.match(story, /Pay with card/)
    assert.match(story, /The shopper pays for the order with a card/)
    assert.match(story, /A declined card shows an error and does not place the order/)
    assert.doesNotMatch(story, /data-filter=/)
    const chosen = renderBugs(bugs({ resolved: 'EPIC-1', selectedKeys: ['SHOP-1', 'SHOP-4'], focusedKey: 'SHOP-4' }))
    assert.equal(chosen.match(/data-select="[^"]+" aria-pressed="true"/g).length, 2)
    assert.match(chosen, /Plan 2 stories/)
    assert.match(chosen, /Opening an order shows its total/)
    const filtered = renderBugs(bugs({ resolved: 'EPIC-1', filter: 'In Testing', selectedKeys: ['SHOP-2'] }))
    assert.match(filtered, /data-select="SHOP-3"/)
    assert.doesNotMatch(filtered, /data-select="SHOP-2"/)
    assert.match(filtered, /Plan this story/)
    assert.match(filtered, /Confirm order/)
  })
})