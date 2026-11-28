export function understandingMessages(facts: string): { role: 'system' | 'user'; content: string }[] {
  return [
    {
      role: 'system',
      content: [
        'You write a grounded project understanding as JSON.',
        'Return {"summary":[{"text":"","kind":"fact","sources":["screen:id"]}],"objectives":[],"journeys":[],"nonFunctional":[]}.',
        'kind is fact, assumption, or decision.',
        'Every statement cites a source id from the facts.',
        'Do not name Vue, Angular, Next.js, a folder, or a command.'
      ].join(' ')
    },
    { role: 'user', content: facts }
  ]
}
