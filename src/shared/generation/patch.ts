export function patchContents(source: string, search: string, replace: string): { ok: true; contents: string } | { ok: false; text: string } {
  if (!search) return { ok: false, text: 'The patch needs the text to replace.' }
  const hits = countOccurrences(source, search)
  if (hits === 0) return { ok: false, text: 'The snippet was not found. Read the file and patch the exact lines.' }
  if (hits > 1) return { ok: false, text: 'The snippet appears more than once. Include more surrounding lines.' }
  return { ok: true, contents: source.replace(search, replace) }
}

function countOccurrences(source: string, search: string): number {
  let count = 0
  let index = 0
  while (index <= source.length) {
    const found = source.indexOf(search, index)
    if (found < 0) return count
    count += 1
    index = found + search.length
  }
  return count
}
