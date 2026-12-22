import type { ComposerAttachment } from './composer'

// The appshot text files sends hold while their chips are still in the composer, by path: how many
// sends, and whether the composer let go of the file meanwhile.
const holds = new Map<string, { sends: number; dropped: boolean }>()

/** Delete an appshot's window text file the composer owns, unless a send holds it: then once the last one gives it back. */
export function deleteAppshotFile(path: string): void {
  const hold = holds.get(path)

  if (hold) {
    hold.dropped = true

    return
  }

  void window.hermesDesktop?.deletePastedText?.(path).catch(() => undefined)
}

/**
 * Hold the appshot text files of a send whose chips stay in the composer until it is answered: the
 * send still reads them. Call the result only once the send was refused, which gives them back.
 * Otherwise they are the message's, and stay on disk like any queued or sent message's.
 */
export function holdAppshotFiles(attachments: readonly ComposerAttachment[]): () => void {
  const paths = attachments.flatMap(({ appshot, path }) => (appshot?.part === 'text' && path ? [path] : []))

  for (const path of paths) {
    const hold = holds.get(path)
    holds.set(path, { sends: (hold?.sends ?? 0) + 1, dropped: hold?.dropped ?? false })
  }

  return () => {
    for (const path of paths) {
      const hold = holds.get(path)!
      hold.sends -= 1

      if (hold.sends === 0) {
        holds.delete(path)

        if (hold.dropped) {
          deleteAppshotFile(path)
        }
      }
    }
  }
}
