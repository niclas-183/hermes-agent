import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

export const COMPOSER_PASTES_DIRNAME = 'composer-pastes'

/** An appshot's id (`src/lib/appshot.ts`): it names the window text file so a sent message can pair it with its screenshot. */
export const APPSHOT_ID_RE = /^[0-9a-f]{8}$/

// writeComposerPaste's own names: `pasted_content_…` or `<slug>_appshot_<id>_…`.
const COMPOSER_PASTE_FILE_RE = /^(?:pasted_content|[a-z0-9-]+_appshot_[0-9a-f]{8})_[\w-]+\.txt$/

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
  appshot?: { app: string; id: string }
): Promise<string> {
  if (appshot && !APPSHOT_ID_RE.test(appshot.id)) {
    throw Object.assign(new Error('savePastedText: invalid appshot id'), { code: 'invalid-appshot-id' })
  }

  const dir = path.join(hermesHome, COMPOSER_PASTES_DIRNAME)
  await fs.promises.mkdir(dir, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').replace('T', '_').replace('Z', '')
  const random = crypto.randomBytes(3).toString('hex')
  const prefix = appshot ? `${windowTextSlug(appshot.app)}_appshot_${appshot.id}` : 'pasted_content'
  const filePath = path.join(dir, `${prefix}_${stamp}_${random}.txt`)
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
