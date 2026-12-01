export function createLimiter(concurrency: number) {
  let running = 0
  const waiting: Array<() => void> = []
  return async function run<Output>(task: () => Promise<Output>, signal?: AbortSignal): Promise<Output> {
    signal?.throwIfAborted()
    await new Promise<void>((resolve, reject) => {
      const start = (): void => {
        signal?.removeEventListener('abort', cancel)
        running += 1
        resolve()
      }
      const cancel = (): void => {
        const index = waiting.indexOf(start)
        if (index >= 0) waiting.splice(index, 1)
        reject(signal?.reason)
      }
      if (running < concurrency) start()
      else {
        waiting.push(start)
        signal?.addEventListener('abort', cancel, { once: true })
      }
    })
    try {
      signal?.throwIfAborted()
      return await task()
    } finally {
      running -= 1
      waiting.shift()?.()
    }
  }
}

export async function mapConcurrent<Input, Output>(
  items: readonly Input[],
  concurrency: number,
  task: (item: Input, index: number) => Promise<Output>
): Promise<Output[]> {
  const results: Output[] = new Array(items.length)
  let next = 0
  let failed = false
  let failure: unknown
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (!failed && next < items.length) {
      const index = next++
      try {
        results[index] = await task(items[index]!, index)
      } catch (error) {
        failed = true
        failure ??= error
      }
    }
  }))
  if (failed) throw failure
  return results
}