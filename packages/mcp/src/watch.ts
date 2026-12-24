import type { FSWatcher } from 'node:fs'
import { readdirSync, watch } from 'node:fs'
import { join } from 'node:path'

/**
 * Calls `onChange` after a change in a components directory. It watches each directory
 * and not its files: a recursive watch loses, on Linux, a file that another one replaces.
 */
export function watchComponents(directory: string, onChange: () => void): () => void {
  const watchers = new Map<string, FSWatcher>()
  let timer: NodeJS.Timeout | undefined

  const notify = (file: string | null): void => {
    if (file?.endsWith('.tmp')) return
    // One save touches several files.
    clearTimeout(timer)
    timer = setTimeout(() => {
      watchAll()
      onChange()
    }, 40)
  }
  const add = (path: string): void => {
    if (watchers.has(path)) return
    const watcher = watch(path, (_, file) => notify(file))
    const forget = (): void => {
      watcher.close()
      watchers.delete(path)
    }
    watcher.on('error', forget)
    watchers.set(path, watcher)
  }
  const watchAll = (): void => {
    const names = readdirSync(directory, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map(({ name }) => name)
    const wanted = new Set([directory, ...names.map((name) => join(directory, name))])
    for (const [path, watcher] of watchers) {
      if (wanted.has(path)) continue
      watcher.close()
      watchers.delete(path)
    }
    for (const path of wanted) {
      try {
        add(path)
      } catch (error) {
        // It was deleted in between.
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
    }
  }

  watchAll()
  return () => {
    clearTimeout(timer)
    watchers.forEach((watcher) => watcher.close())
  }
}
