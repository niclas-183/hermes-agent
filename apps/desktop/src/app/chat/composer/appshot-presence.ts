import { atom, type WritableAtom } from 'nanostores'

/*
 * How a fresh appshot's chip shows in the composer, by appshot id. Presentation only: never part of
 * the attachment, never persisted, gone with the window. The screenshot hook sets an id before its
 * image attaches, so the chip reads it on its very first render; appshot-motion.ts clears it.
 */

/**
 * `held`: drawn invisible (its layout kept, so the overlay's copy can land on its thumbnail) until the
 * copy lands or it fades in. `entering`: no landing is coming; it fades in as it first renders.
 */
export type AppshotEntry = 'held' | 'entering'

export const $appshotEntries = atom<Readonly<Record<string, AppshotEntry>>>({})

/** Appshots whose window text main is still reading: their chip says so until the read ends, whatever its outcome. */
export const $readingAppshots = atom<Readonly<Record<string, true>>>({})

function setKey<T>(store: WritableAtom<Readonly<Record<string, T>>>, id: string, value: T | undefined) {
  const current = store.get()

  if (current[id] === value) {
    return
  }

  const { [id]: _previous, ...rest } = current
  store.set(value === undefined ? rest : { ...rest, [id]: value })
}

export const setAppshotEntry = (id: string, entry: AppshotEntry | undefined) => setKey($appshotEntries, id, entry)

/** Once appshot `id`'s chip is not held any more: its copy landed, it faded in, or it is gone. A hold always ends (its cap). */
export function whenAppshotShown(id: string): Promise<void> {
  return new Promise(resolve => {
    const off = $appshotEntries.subscribe(entries => {
      if (entries[id] !== 'held') {
        // Not from inside the first call, which comes before `off` exists.
        queueMicrotask(() => off())
        resolve()
      }
    })
  })
}

export const setAppshotReading = (id: string, reading: boolean) => setKey($readingAppshots, id, reading || undefined)
