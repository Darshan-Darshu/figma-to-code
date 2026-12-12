const EMPTY_LINK = 'Enter a Jira link.'
const UNKNOWN_ISSUE = 'That issue is not in the mock catalog.'
const UNREADABLE = 'The project context could not be read.'
const STORY_DOCUMENT_ID = 'jira-story'
const FILTERS = ['All', 'To Do', 'In Development', 'In Testing', 'Done']

const STORIES = {
  'SHOP-1': {
    type: 'story',
    key: 'SHOP-1',
    summary: 'Add address',
    status: 'To Do',
    description: 'The shopper enters a shipping address before payment.',
    acceptanceCriteria: [
      'The address form requires a street, city, and postal code.',
      'Saving the address keeps it on the order.'
    ]
  },
  'SHOP-2': {
    type: 'story',
    key: 'SHOP-2',
    summary: 'Pay with card',
    status: 'In Development',
    description: 'The shopper pays for the order with a card.',
    acceptanceCriteria: [
      'The card form requires a number, expiry, and security code.',
      'A declined card shows an error and does not place the order.'
    ]
  },
  'SHOP-3': {
    type: 'story',
    key: 'SHOP-3',
    summary: 'Confirm order',
    status: 'In Testing',
    description: 'The shopper reviews the order and confirms it.',
    acceptanceCriteria: [
      'The review shows the address, card, and total.',
      'Confirming the order places it.'
    ]
  },
  'SHOP-4': {
    type: 'story',
    key: 'SHOP-4',
    summary: 'Order history',
    status: 'Done',
    description: 'The shopper can see orders they have placed.',
    acceptanceCriteria: [
      'The history lists each placed order.',
      'Opening an order shows its total.'
    ]
  }
}

const ISSUES = {
  ...STORIES,
  'EPIC-1': {
    type: 'epic',
    key: 'EPIC-1',
    summary: 'Checkout',
    children: ['SHOP-1', 'SHOP-2', 'SHOP-3', 'SHOP-4']
  }
}

function issueKey(value) {
  const text = String(value ?? '').trim()
  if (!text) return ''
  try {
    const url = new URL(text)
    const parts = url.pathname.split('/').filter(Boolean)
    const browse = parts.indexOf('browse')
    const key = browse >= 0 ? parts[browse + 1] : parts[parts.length - 1]
    return decodeURIComponent(key || '').toUpperCase()
  } catch {
    return text.toUpperCase()
  }
}

function resolveLink(value) {
  const key = issueKey(value)
  if (!key) return { error: EMPTY_LINK }
  const issue = ISSUES[key]
  if (!issue) return { error: UNKNOWN_ISSUE }
  if (issue.type === 'epic') {
    return { kind: 'epic', epic: issue, stories: issue.children.map((child) => STORIES[child]) }
  }
  return { kind: 'story', story: issue }
}

function filterStories(stories, status) {
  if (!status || status === 'All') return stories.slice()
  return stories.filter((story) => story.status === status)
}

function storySection(story) {
  const criteria = story.acceptanceCriteria.map((item) => `- ${item}`).join('\n')
  return `# ${story.key} ${story.summary}\n\n## Description\n\n${story.description}\n\n## Acceptance criteria\n\n${criteria}\n`
}

function storyDocument(storyOrStories) {
  const stories = Array.isArray(storyOrStories) ? storyOrStories : [storyOrStories]
  return {
    id: STORY_DOCUMENT_ID,
    name: `${stories.map((story) => story.key).join('-')}.md`,
    text: stories.map(storySection).join('\n')
  }
}

function attachStoryDocument(snapshot, document) {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return { error: UNREADABLE }
  const project = snapshot.project
  if (!project || typeof project !== 'object' || Array.isArray(project) || !Array.isArray(project.documents)) return { error: UNREADABLE }
  const documents = project.documents.slice()
  const index = documents.findIndex((item) => item && item.id === document.id)
  if (index >= 0) documents[index] = document
  else documents.push(document)
  return { snapshot: { ...snapshot, project: { ...project, documents } } }
}

module.exports = {
  EMPTY_LINK,
  FILTERS,
  STORY_DOCUMENT_ID,
  UNKNOWN_ISSUE,
  UNREADABLE,
  attachStoryDocument,
  filterStories,
  issueKey,
  resolveLink,
  storyDocument
}
