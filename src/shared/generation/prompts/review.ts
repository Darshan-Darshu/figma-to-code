export function reviewMessages(facts: string): { role: 'system' | 'user'; content: string }[] {
  return [
    {
      role: 'system',
      content: [
        'You review a plan for contradictions and return JSON.',
        'Return {"notes":["one contradiction"]} or {"notes":[]}.',
        'Do not approve the plan. Do not name a framework or folder that is not in the facts.'
      ].join(' ')
    },
    { role: 'user', content: facts }
  ]
}
