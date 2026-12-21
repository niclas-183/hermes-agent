// Appshot shutter click. A short camera "ka-chick" the moment an appshot's picture is taken, so
// the capture is heard even when Hermes stays behind or motion is off. Two band-passed noise
// bursts (the shutter opening, then closing a little lower) over a faint low thump. Synthesised
// with WebAudio like the other cues (wake-sound.ts): no sample or licensed audio to ship.

import { getAudioContext } from '@/lib/audio-context'
import { $appshotShutterSound } from '@/store/appshot-sound'
import { $hapticsMuted } from '@/store/haptics'

const NOISE_SECONDS = 0.06

function whiteNoise(ac: AudioContext): AudioBuffer {
  const buffer = ac.createBuffer(1, Math.ceil(ac.sampleRate * NOISE_SECONDS), ac.sampleRate)
  const samples = buffer.getChannelData(0)

  for (let i = 0; i < samples.length; i++) {
    samples[i] = Math.random() * 2 - 1
  }

  return buffer
}

// A fast exponential attack into an exponential decay: a crisp edge without the pop of a hard step.
function envelope(ac: AudioContext, t0: number, peak: number, attack: number, decay: number): GainNode {
  const env = ac.createGain()
  env.gain.setValueAtTime(0.0001, t0)
  env.gain.exponentialRampToValueAtTime(peak, t0 + attack)
  env.gain.exponentialRampToValueAtTime(0.0001, t0 + attack + decay)

  return env
}

function burst(ac: AudioContext, master: GainNode, noise: AudioBuffer, t0: number, freq: number, peak: number, decay: number) {
  const source = ac.createBufferSource()
  const band = ac.createBiquadFilter()
  const env = envelope(ac, t0, peak, 0.0015, decay)

  source.buffer = noise
  band.type = 'bandpass'
  band.frequency.setValueAtTime(freq, t0)
  band.Q.setValueAtTime(0.8, t0)

  source.connect(band)
  band.connect(env)
  env.connect(master)
  source.start(t0)
  source.stop(t0 + NOISE_SECONDS)
}

function thump(ac: AudioContext, master: GainNode, t0: number) {
  const osc = ac.createOscillator()
  const env = envelope(ac, t0, 0.08, 0.001, 0.045)

  osc.type = 'sine'
  osc.frequency.setValueAtTime(120, t0)
  osc.frequency.exponentialRampToValueAtTime(60, t0 + 0.046)

  osc.connect(env)
  env.connect(master)
  osc.start(t0)
  osc.stop(t0 + 0.06)
}

/** Play the shutter click, unless sounds are muted or the Appshots "Shutter sound" is off. Never throws. */
export function playShutterSound(): void {
  if ($hapticsMuted.get() || !$appshotShutterSound.get()) {
    return
  }

  const ac = getAudioContext()

  if (!ac) {
    return
  }

  try {
    const master = ac.createGain()
    master.gain.setValueAtTime(0.5, ac.currentTime)
    master.connect(ac.destination)

    const t0 = ac.currentTime + 0.01
    const noise = whiteNoise(ac)
    thump(ac, master, t0)
    burst(ac, master, noise, t0, 4000, 0.3, 0.03)
    // The closing leaf rings a little longer: the click's tail, ~130 ms after the opening.
    burst(ac, master, noise, t0 + 0.07, 2800, 0.22, 0.05)
  } catch {
    // WebAudio can throw if the context died mid-call; a missed click must never break the capture.
  }
}
