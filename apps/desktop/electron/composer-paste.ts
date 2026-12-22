import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

export const COMPOSER_PASTES_DIRNAME = 'composer-pastes'

/** An appshot's id (`src/lib/appshot.ts`): it names the window text file so a sent message can pair it with its screenshot. */
export const APPSHOT_ID_RE = /^[0-9a-f]{8}$/

const APPSHOT_STAMP = String.raw`\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])_(?:[01]\d|2[0-3])(?:-[0-5]\d){2}`

/** When an appshot was captured, local time: `YYYY-MM-DD_HH-mm-ss`. */
export const APPSHOT_STAMP_RE = new RegExp(`^${APPSHOT_STAMP}$`)

/** The capture a window text file is named after. No `app`: none was known, or the person removed it. */
export interface AppshotFileName {
  app?: string
  id: string
  stamp: string
}

// Each removed part rewrites an appshot's file beside the one before it, so a handful is plenty.
const MAX_APPSHOT_FILES = 99

// What windowTextSlug makes: at most 40 chars, single dashes, none at either end.
const APPSHOT_SLUG = '(?=[a-z0-9-]{1,40}_)[a-z0-9]+(?:-[a-z0-9]+)*'

// writeComposerPaste's own names, nothing else: `pasted_content_…`, or `appshot_[<slug>_]<stamp>_<id>`
// with `-2` up to `-99` (MAX_APPSHOT_FILES) behind it.
const COMPOSER_PASTE_FILE_RE = new RegExp(
  String.raw`^(?:pasted_content_[\w-]+|appshot_(?:${APPSHOT_SLUG}_)?${APPSHOT_STAMP}_[0-9a-f]{8}(?:-(?:[2-9]|[1-9]\d))?)\.txt$`
)

/** An appshot's window text file is named after its app (never the window title): ASCII, at most 40 chars. */
function windowTextSlug(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 40)
    .replace(/^-|-$/g, '')

  return slug || 'window'
}

/**
 * Write an appshot's window text under its own name, `-2`, `-3`, … once that is taken: a queued or
 * sent message may still need the file a rewrite replaces, so no file is ever written over.
 */
async function writeAppshotText(dir: string, text: string, { app, id, stamp }: AppshotFileName): Promise<string> {
  const name = ['appshot', ...(app === undefined ? [] : [windowTextSlug(app)]), stamp, id].join('_')

  for (let copy = 1; ; copy += 1) {
    const filePath = path.join(dir, copy === 1 ? `${name}.txt` : `${name}-${copy}.txt`)

    try {
      await fs.promises.writeFile(filePath, text, { encoding: 'utf8', flag: 'wx' })

      return filePath
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'EEXIST' || copy === MAX_APPSHOT_FILES) {
        throw error
      }
    }
  }
}

/**
 * Persist a large plain-text paste as a `.txt` file the composer can attach
 * as a chip instead of flooding the input. The renderer never chooses the
 * path: the file lands in a Desktop-managed directory with a generated name,
 * mirroring how `writeComposerImage` handles pasted images.
 *
 * `hermesHome` must be the HERMES_HOME root, not Electron's userData dir: the
 * backend admits `@file:` attachments outside the chat's cwd only from
 * `<HERMES_HOME>/composer-pastes` (agent/context_references.py::_resolve_path),
 * and on Linux/macOS userData is a different tree (#117149).
 */
export async function writeComposerPaste(
  hermesHome: string,
  text: string,
  appshot?: AppshotFileName
): Promise<string> {
  if (appshot && !APPSHOT_ID_RE.test(appshot.id)) {
    throw Object.assign(new Error('savePastedText: invalid appshot id'), { code: 'invalid-appshot-id' })
  }

  if (appshot && !APPSHOT_STAMP_RE.test(appshot.stamp)) {
    throw Object.assign(new Error('savePastedText: invalid appshot stamp'), { code: 'invalid-appshot-stamp' })
  }

  const dir = path.join(hermesHome, COMPOSER_PASTES_DIRNAME)
  await fs.promises.mkdir(dir, { recursive: true })

  if (appshot) {
    return writeAppshotText(dir, text, appshot)
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-').replace('T', '_').replace('Z', '')
  const random = crypto.randomBytes(3).toString('hex')
  const filePath = path.join(dir, `pasted_content_${stamp}_${random}.txt`)
  await fs.promises.writeFile(filePath, text, 'utf8')

  return filePath
}

const notComposerPaste = () =>
  Object.assign(new Error('deletePastedText: not a composer paste file'), { code: 'invalid-path' })

/**
 * Delete one file writeComposerPaste wrote, e.g. window text whose chip was
 * never added. Refuses anything but a regular, generated-name file directly in
 * `<HERMES_HOME>/composer-pastes`: no traversal, no other directory, no
 * symlink. False when it is already gone.
 */
export async function deleteComposerPaste(hermesHome: string, filePath: string): Promise<boolean> {
  const target = path.resolve(filePath)

  if (
    !path.isAbsolute(filePath) ||
    path.dirname(target) !== path.resolve(hermesHome, COMPOSER_PASTES_DIRNAME) ||
    !COMPOSER_PASTE_FILE_RE.test(path.basename(target))
  ) {
    throw notComposerPaste()
  }

  let stat: fs.Stats

  try {
    stat = await fs.promises.lstat(target)
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return false
    }

    throw error
  }

  if (!stat.isFile()) {
    throw notComposerPaste()
  }

  await fs.promises.unlink(target)

  return true
}
