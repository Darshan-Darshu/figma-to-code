export interface PromptSection {
  id: string
  priority: number
  text: string
  truncate: 'tail' | 'drop'
}

export function renderPrompt(sections: PromptSection[], budget: number): { text: string; dropped: string[] } {
  const ranked = sections.filter((section) => section.text.trim().length > 0).sort((left, right) => right.priority - left.priority)
  const kept: { priority: number; text: string }[] = []
  const dropped: string[] = []
  let remaining = budget
  for (const section of ranked) {
    const separator = kept.length > 0 ? 2 : 0
    const room = remaining - separator
    if (room <= 0) {
      dropped.push(section.id)
      continue
    }
    if (section.text.length <= room) {
      kept.push({ priority: section.priority, text: section.text })
      remaining = room - section.text.length
      continue
    }
    if (section.truncate === 'tail') {
      kept.push({ priority: section.priority, text: section.text.slice(section.text.length - room) })
      remaining = 0
      continue
    }
    dropped.push(section.id)
  }
  const text = kept.sort((left, right) => right.priority - left.priority).map((section) => section.text).join('\n\n')
  return { text, dropped }
}
