const { FILTERS, filterStories, resolveLink } = require('./jira-mock')

const PLAN_RUNNING = 'A plan is already running.'
const NO_PROJECT = 'Open this project from the Figma app first.'

function emptyBugs() {
  return { link: '', resolved: '', filter: 'All', selectedKeys: [], focusedKey: '', error: '' }
}

function selectedKeysOf(state) {
  if (Array.isArray(state?.selectedKeys)) return state.selectedKeys.filter((key) => typeof key === 'string' && key)
  if (typeof state?.selectedKey === 'string' && state.selectedKey) return [state.selectedKey]
  return []
}

function loadLink(state, value) {
  const link = String(value ?? '').trim()
  const next = { ...state, link }
  const resolved = resolveLink(link)
  if (resolved.error) return { ...next, error: resolved.error }
  if (resolved.kind === 'story') {
    return { ...next, error: '', resolved: resolved.story.key, selectedKeys: [resolved.story.key], focusedKey: resolved.story.key }
  }
  const selectedKeys = selectedKeysOf(state).filter((key) => resolved.stories.some((story) => story.key === key))
  const focusedKey = selectedKeys.includes(state.focusedKey) ? state.focusedKey : ''
  return { ...next, error: '', resolved: resolved.epic.key, selectedKeys, focusedKey }
}

function setFilter(state, value) {
  const filter = FILTERS.includes(value) ? value : state.filter || 'All'
  return { ...state, filter }
}

function selectStory(state, key) {
  const resolved = resolveLink(state.resolved)
  if (resolved.error || resolved.kind !== 'epic') return state
  if (!resolved.stories.some((story) => story.key === key)) return state
  const selectedKeys = selectedKeysOf(state)
  const has = selectedKeys.includes(key)
  const nextKeys = has ? selectedKeys.filter((item) => item !== key) : [...selectedKeys, key]
  const focusedKey = has ? (state.focusedKey === key ? nextKeys[nextKeys.length - 1] || '' : state.focusedKey) : key
  return { ...state, selectedKeys: nextKeys, focusedKey }
}

function visibleBugs(state) {
  const resolved = state.resolved ? resolveLink(state.resolved) : null
  if (!resolved || resolved.error) return { kind: 'empty', error: state.error || '' }
  const selectedKeys = selectedKeysOf(state)
  if (resolved.kind === 'story') return { kind: 'story', story: resolved.story, error: state.error || '' }
  const filter = FILTERS.includes(state.filter) ? state.filter : 'All'
  const stories = filterStories(resolved.stories, filter)
  const selected = stories.filter((story) => selectedKeys.includes(story.key))
  const focused = stories.find((story) => story.key === state.focusedKey && selectedKeys.includes(story.key)) || null
  const selectedCount = resolved.stories.filter((story) => selectedKeys.includes(story.key)).length
  return { kind: 'epic', epic: resolved.epic, stories, selected, focused, selectedCount, filter, error: state.error || '' }
}

function selectedStories(state) {
  const resolved = state.resolved ? resolveLink(state.resolved) : null
  if (!resolved || resolved.error) return []
  if (resolved.kind === 'story') return [resolved.story]
  const keys = new Set(selectedKeysOf(state))
  return resolved.stories.filter((story) => keys.has(story.key))
}

function normalizeBugs(value) {
  const link = typeof value?.link === 'string' ? value.link : ''
  const resolved = typeof value?.resolved === 'string' ? value.resolved : ''
  const filter = FILTERS.includes(value?.filter) ? value.filter : 'All'
  const selectedKeys = selectedKeysOf(value)
  const focusedKey = typeof value?.focusedKey === 'string' && selectedKeys.includes(value.focusedKey) ? value.focusedKey : ''
  return { link, resolved, filter, selectedKeys, focusedKey, error: '' }
}

module.exports = {
  NO_PROJECT,
  PLAN_RUNNING,
  emptyBugs,
  loadLink,
  normalizeBugs,
  selectStory,
  selectedStories,
  setFilter,
  visibleBugs
}
