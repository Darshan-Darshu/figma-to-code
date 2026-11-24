export class FigmaUrlError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'FigmaUrlError'
  }
}

const FILE_KEY = /^[A-Za-z0-9]+$/

export function parseFigmaFileUrl(input: string): { fileKey: string } {
  let url: URL
  try {
    url = new URL(input.trim())
  } catch {
    throw new FigmaUrlError('Enter a Figma file URL.')
  }

  const host = url.hostname.toLowerCase()
  if (host !== 'figma.com' && host !== 'www.figma.com') {
    throw new FigmaUrlError('Enter a figma.com file URL.')
  }

  const parts = url.pathname.split('/').filter(Boolean)
  const kind = parts[0]
  if (kind === 'board' || kind === 'figjam') {
    throw new FigmaUrlError('FigJam boards cannot be imported. Use a Figma design file URL.')
  }

  const fileKey = parts[1]
  if ((kind === 'design' || kind === 'file') && fileKey && FILE_KEY.test(fileKey)) {
    return { fileKey }
  }

  throw new FigmaUrlError('Use a figma.com/design or figma.com/file URL.')
}
