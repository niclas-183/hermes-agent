import { atom } from 'nanostores'

import { persistStore } from '@/lib/persist-store'
import { persistBoolean, storedBoolean } from '@/lib/storage'

const SHUTTER_SOUND_STORAGE_KEY = 'hermes.desktop.appshotShutterSound'

/** Whether a taken appshot clicks like a camera shutter. The shared sound mute silences it too. */
export const $appshotShutterSound = atom(storedBoolean(SHUTTER_SOUND_STORAGE_KEY, true))

persistStore(
  $appshotShutterSound,
  (on, options) => persistBoolean(SHUTTER_SOUND_STORAGE_KEY, on, options),
  true
)

// The click plays in whichever window receives the capture, not the settings window.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', event => {
    if (event.key === SHUTTER_SOUND_STORAGE_KEY) {
      $appshotShutterSound.set(storedBoolean(SHUTTER_SOUND_STORAGE_KEY, true))
    }
  })
}

export function setAppshotShutterSound(on: boolean) {
  $appshotShutterSound.set(on)
}
