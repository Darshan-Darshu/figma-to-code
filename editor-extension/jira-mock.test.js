const assert = require('node:assert/strict')
const { describe, it } = require('node:test')
const { STORY_DOCUMENT_ID, UNKNOWN_ISSUE, UNREADABLE, attachStoryDocument, filterStories, resolveLink, storyDocument } = require('./jira-mock')

describe('jira mock', () => {
  it('resolves a story link to that story', () => {
    const resolved = resolveLink('https://example.atlassian.net/browse/SHOP-2')
    assert.equal(resolved.kind, 'story')
    assert.equal(resolved.story.key, 'SHOP-2')
    assert.equal(resolved.story.summary, 'Pay with card')
    assert.equal(resolveLink('SHOP-2').story.key, 'SHOP-2')
  })

  it('resolves an epic link to its stories', () => {
    const resolved = resolveLink('https://example.atlassian.net/browse/EPIC-1')
    assert.equal(resolved.kind, 'epic')
    assert.deepEqual(resolved.stories.map((story) => story.key), ['SHOP-1', 'SHOP-2', 'SHOP-3', 'SHOP-4'])
  })

  it('keeps only the stories in the selected status', () => {
    const resolved = resolveLink('EPIC-1')
    assert.deepEqual(filterStories(resolved.stories, 'In Testing').map((story) => story.key), ['SHOP-3'])
  })

  it('rejects an unknown key', () => {
    assert.equal(resolveLink('https://example.atlassian.net/browse/NOPE-1').error, UNKNOWN_ISSUE)
  })

  it('formats the story context and replaces the previous story document', () => {
    const document = storyDocument(resolveLink('SHOP-2').story)
    assert.equal(document.id, STORY_DOCUMENT_ID)
    assert.equal(document.name, 'SHOP-2.md')
    assert.match(document.text, /# SHOP-2 Pay with card/)
    assert.match(document.text, /The shopper pays for the order with a card/)
    assert.match(document.text, /A declined card shows an error and does not place the order/)
    const snapshot = { project: { fileKey: 'file', documents: [{ id: 'notes', name: 'notes.md', text: 'Keep me' }, document] } }
    const combined = storyDocument([resolveLink('SHOP-1').story, resolveLink('SHOP-3').story])
    assert.equal(combined.name, 'SHOP-1-SHOP-3.md')
    assert.match(combined.text, /# SHOP-1 Add address/)
    assert.match(combined.text, /# SHOP-3 Confirm order/)
    const next = storyDocument(resolveLink('SHOP-3').story)
    const attached = attachStoryDocument(snapshot, next)
    assert.deepEqual(attached.snapshot.project.documents.map((item) => item.id), ['notes', STORY_DOCUMENT_ID])
    assert.equal(attached.snapshot.project.documents[1].name, 'SHOP-3.md')
    assert.equal(attached.snapshot.project.documents[0].text, 'Keep me')
    assert.equal(snapshot.project.documents[1].name, 'SHOP-2.md')
    assert.equal(attachStoryDocument({ project: { documents: {} } }, next).error, UNREADABLE)
  })
})
