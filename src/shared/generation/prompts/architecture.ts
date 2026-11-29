export function architectureMessages(facts: string, sources: readonly string[]): { role: 'system' | 'user'; content: string }[] {
  const screens = sources.filter((id) => id.startsWith('screen:'))
  const other = sources.filter((id) => !id.startsWith('screen:') && !id.startsWith('node:')).slice(0, 40)
  const cited = screens[0] || other[0] || ''
  const sourceList = cited ? `["${cited}"]` : '[]'
  return [
    {
      role: 'system',
      content: [
        'You propose architecture details as JSON for the recorded framework only.',
        `Return {"stateManagement":{"text":"","kind":"assumption","sources":${sourceList}},"environment":{"text":"","kind":"assumption","sources":${sourceList}},"decisions":[{"id":"routing","topic":"routing","choice":"","reasoning":"","alternatives":[],"tradeoffs":"","needsApproval":true,"sources":${sourceList}}]}.`,
        'The screens to generate are the annotation screens. Cite each one by its annotation name.',
        `Annotation screens: ${screens.join(', ') || 'the screen source fields in the facts'}.`,
        'A Figma node id is a layer inside an annotation screen, not a separate screen.',
        other.length > 0 ? `Other sources you may cite: ${other.join(', ')}.` : '',
        'Copy a source exactly. Every sources array needs one id from that list. Do not name Vue, Angular, Next.js, or an unrecorded folder.'
      ].filter(Boolean).join(' ')
    },
    { role: 'user', content: facts }
  ]
}
