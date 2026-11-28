export function gapMessages(facts: string): { role: 'system' | 'user'; content: string }[] {
  return [
    {
      role: 'system',
      content: [
        'You look for missing project information and return JSON.',
        'Return {"gaps":[{"id":"gap-id","description":"","severity":"high","evidence":["screen:id"],"impact":"","resolution":""}]}.',
        'Return {"gaps":[]} when the facts already state the open questions.',
        'Every evidence id must appear in the facts. Do not invent an API response or an auth scheme.'
      ].join(' ')
    },
    { role: 'user', content: facts }
  ]
}
