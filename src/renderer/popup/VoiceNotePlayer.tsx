/**
 * VoiceNotePlayer — Platform-authentic interactive audio / voice note widget.
 *
 * Playback has three tiers, in order of how good the result is:
 *
 *  1. **The audio itself**, when the adapter extracted it (`audioUrl`). This is
 *     the real thing, played locally: no round trip, no hidden window, and it
 *     works on every platform whose adapter ships the bytes — which is why the
 *     adapters are expected to. Seeking, speed and the progress bar are all
 *     honest here, because we are the ones playing.
 *  2. **The platform's own player**, driven over IPC, when there are no bytes to
 *     play. Whatever the platform does with the click is what the user hears.
 *  3. **Saying so**, when neither worked.
 *
 * Tier 3 is the part that used to be missing. With no audio and no working
 * platform button this widget animated a waveform and a ticking clock anyway, so
 * a voice note that played nothing looked exactly like one that played fine.
 * A progress bar that advances in silence is a lie the user has no way to catch;
 * `unavailable` exists so the widget can decline to tell it.
 */
import { useState, useEffect, useMemo, useCallback, useRef } from 'react'
import type { PlatformId } from '@shared/types'
import { PlayIcon, PauseIcon, MicIcon } from '../shared/icons'

interface VoiceNotePlayerProps {
  platformId: PlatformId
  duration?: string
  isOutgoing: boolean
  waveform?: number[]
  /** Actual audio source — data URL, blob URL, or http URL. Enables real playback. */
  audioUrl?: string
  /**
   * Ask the platform to play the note in its own (hidden) view. Resolving `false`
   * — or rejecting — means it could not, and is reported to the user as such
   * rather than being animated over. `void` is accepted for callers that have
   * nothing to report and is treated as success.
   */
  onPlayPlatform?: () => void | boolean | Promise<void | boolean>
}

/** How long the "could not play" state stays up before the control resets. */
const UNAVAILABLE_MS = 3200

// Generate realistic pseudo-random soundwave bars based on duration string
function generateWaveform(seedStr: string, count = 26): number[] {
  let hash = 0
  for (let i = 0; i < seedStr.length; i++) {
    hash = (hash << 5) - hash + seedStr.charCodeAt(i)
    hash |= 0
  }
  const bars: number[] = []
  for (let i = 0; i < count; i++) {
    const pseudo = Math.abs(Math.sin(hash + i * 0.45))
    bars.push(0.18 + pseudo * 0.77)
  }
  return bars
}

function dataUrlToBlob(dataUrl: string): Blob | null {
  try {
    const parts = dataUrl.split(',')
    if (parts.length < 2) return null
    const mimeMatch = parts[0].match(/:(.*?);/)
    const mime = mimeMatch ? mimeMatch[1] : 'audio/webm'
    const bstr = atob(parts[1])
    let n = bstr.length
    const u8arr = new Uint8Array(n)
    while (n--) {
      u8arr[n] = bstr.charCodeAt(n)
    }
    return new Blob([u8arr], { type: mime })
  } catch {
    return null
  }
}

export function VoiceNotePlayer({
  platformId,
  duration = '0:18',
  isOutgoing,
  waveform,
  audioUrl,
  onPlayPlatform
}: VoiceNotePlayerProps): JSX.Element {
  /**
   * `idle` → nothing playing. `playing` → audio is actually audible (or the
   * platform has confirmed it started). `unavailable` → the note could not be
   * played at all, and the widget is saying so.
   */
  const [phase, setPhase] = useState<'idle' | 'playing' | 'unavailable'>('idle')
  const [progress, setProgress] = useState(0) // 0 to 1
  const [speed, setSpeed] = useState<'1x' | '1.5x' | '2x'>('1x')
  const [realDuration, setRealDuration] = useState<string | null>(null)
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const animFrameRef = useRef<number | null>(null)
  /** Guards against a slow platform call landing after the user moved on. */
  const playSeqRef = useRef(0)

  const isPlaying = phase === 'playing'

  // Parse the display duration in seconds (for simulation fallback)
  const parsedSeconds = useMemo(() => {
    const d = realDuration || duration
    const parts = d.split(':').map(Number)
    if (parts.length === 2 && !isNaN(parts[0]) && !isNaN(parts[1])) {
      return parts[0] * 60 + parts[1]
    }
    return 18
  }, [duration, realDuration])

  const bars = useMemo(() => {
    return waveform && waveform.length > 0 ? waveform : generateWaveform(duration)
  }, [waveform, duration])

  // Create / destroy the real Audio element when audioUrl changes
  useEffect(() => {
    if (!audioUrl) return

    let effectiveUrl = audioUrl
    let objectUrlToRevoke: string | null = null

    if (audioUrl.startsWith('data:')) {
      const blob = dataUrlToBlob(audioUrl)
      if (blob) {
        effectiveUrl = URL.createObjectURL(blob)
        objectUrlToRevoke = effectiveUrl
      }
    }

    const audio = new Audio(effectiveUrl)
    audio.preload = 'metadata'
    audioRef.current = audio

    const onLoaded = (): void => {
      if (audio.duration && isFinite(audio.duration) && audio.duration > 0) {
        const secs = Math.round(audio.duration)
        const m = Math.floor(secs / 60)
        const s = secs % 60
        setRealDuration(`${m}:${s < 10 ? '0' : ''}${s}`)
      }
    }

    const onEnded = (): void => {
      setPhase('idle')
      setProgress(0)
      if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current)
    }

    audio.addEventListener('loadedmetadata', onLoaded)
    audio.addEventListener('ended', onEnded)

    return () => {
      audio.pause()
      audio.removeEventListener('loadedmetadata', onLoaded)
      audio.removeEventListener('ended', onEnded)
      if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current)
      audioRef.current = null
      if (objectUrlToRevoke) {
        URL.revokeObjectURL(objectUrlToRevoke)
      }
    }
  }, [audioUrl])

  // A note with no playable audio that is left mid-`unavailable` would keep the
  // widget's only control looking broken; reset it so the next press tries again.
  useEffect(() => {
    if (phase !== 'unavailable') return
    const timer = setTimeout(() => setPhase('idle'), UNAVAILABLE_MS)
    return () => clearTimeout(timer)
  }, [phase])

  // Sync speed changes to the real audio element
  useEffect(() => {
    const audio = audioRef.current
    if (audio) {
      audio.playbackRate = speed === '1x' ? 1 : speed === '1.5x' ? 1.5 : 2
    }
  }, [speed])

  // Animation loop to sync progress bar with real audio currentTime
  const startProgressLoop = useCallback(() => {
    const tick = (): void => {
      const audio = audioRef.current
      if (audio) {
        const dur = (audio.duration && isFinite(audio.duration) && audio.duration > 0) ? audio.duration : parsedSeconds
        if (dur > 0) {
          setProgress(Math.min(1, audio.currentTime / dur))
        }
      }
      if (audioRef.current && !audioRef.current.paused) {
        animFrameRef.current = requestAnimationFrame(tick)
      }
    }
    animFrameRef.current = requestAnimationFrame(tick)
  }, [parsedSeconds])

  // Visual ticker for playback we do not own (the platform's own player). It
  // cannot know the platform's real position, so it walks the note's known
  // length and stops there — the point is only to show that something is
  // playing, and how long is left, not to claim sample accuracy.
  useEffect(() => {
    if (audioUrl || !isPlaying) return
    const rate = speed === '1x' ? 1 : speed === '1.5x' ? 1.5 : 2
    const intervalMs = 50
    const step = (intervalMs / (parsedSeconds * 1000)) * rate

    const timer = setInterval(() => {
      setProgress((prev) => {
        if (prev >= 1) {
          setPhase('idle')
          return 0
        }
        return prev + step
      })
    }, intervalMs)

    return () => clearInterval(timer)
  }, [audioUrl, isPlaying, parsedSeconds, speed])

  const handlePlayToggle = useCallback(() => {
    const audio = audioRef.current
    if (audio && audioUrl) {
      // Tier 1 — the real bytes, played here.
      if (isPlaying) {
        audio.pause()
        if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current)
        setPhase('idle')
        return
      }
      if (progress >= 1) {
        audio.currentTime = 0
        setProgress(0)
      }
      audio.playbackRate = speed === '1x' ? 1 : speed === '1.5x' ? 1.5 : 2
      void audio
        .play()
        .then(() => {
          setPhase('playing')
          startProgressLoop()
        })
        .catch(() => {
          // If local audio play fails, fall back to platform play if available
          if (onPlayPlatform) {
            const seq = ++playSeqRef.current
            Promise.resolve(onPlayPlatform())
              .then((ok) => {
                if (seq !== playSeqRef.current) return
                if (ok === false) {
                  setPhase('unavailable')
                  return
                }
                if (progress >= 1) setProgress(0)
                setPhase('playing')
              })
              .catch(() => {
                if (seq === playSeqRef.current) setPhase('unavailable')
              })
            return
          }
          setPhase('unavailable')
        })
      return
    }

    // Tier 2 / 3 — no bytes here, so the platform's own player is the only hope.
    if (isPlaying) {
      setPhase('idle')
      return
    }
    if (!onPlayPlatform) {
      setPhase('unavailable')
      return
    }

    const seq = ++playSeqRef.current
    Promise.resolve(onPlayPlatform())
      .then((ok) => {
        if (seq !== playSeqRef.current) return
        if (ok === false) {
          setPhase('unavailable')
          return
        }
        if (progress >= 1) setProgress(0)
        setPhase('playing')
      })
      .catch(() => {
        if (seq === playSeqRef.current) setPhase('unavailable')
      })
  }, [audioUrl, isPlaying, progress, speed, startProgressLoop, onPlayPlatform])

  const handleSpeedToggle = useCallback((e: React.MouseEvent) => {
    e.stopPropagation()
    setSpeed((prev) => (prev === '1x' ? '1.5x' : prev === '1.5x' ? '2x' : '1x'))
  }, [])

  // Seek when clicking on the waveform
  const handleSeek = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      // With no audio element the progress bar is an animation, not a position:
      // seeking would move a marker that nothing is reading. Ignore the click
      // rather than let it look like a jump that had an effect.
      const audio = audioRef.current
      if (!audio) return
      const rect = e.currentTarget.getBoundingClientRect()
      const pos = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
      setProgress(pos)
      const dur = (audio.duration && isFinite(audio.duration) && audio.duration > 0) ? audio.duration : parsedSeconds
      audio.currentTime = pos * dur
    },
    [parsedSeconds]
  )

  const displayDuration = realDuration || duration
  const totalSecs = parsedSeconds
  const currentSeconds = Math.floor(progress * totalSecs)
  const displayMin = Math.floor(currentSeconds / 60)
  const displaySec = currentSeconds % 60
  const timeDisplay =
    phase === 'unavailable'
      ? "Can't play"
      : isPlaying
        ? `${displayMin}:${displaySec < 10 ? '0' : ''}${displaySec}`
        : displayDuration

  // Platform-specific styling
  const accentColor =
    platformId === 'whatsapp'
      ? isOutgoing
        ? 'bg-[#53bdeb]'
        : 'bg-[#25d366]'
      : platformId === 'instagram'
        ? isOutgoing
          ? 'bg-white'
          : 'bg-[#e1306c]'
        : platformId === 'telegram'
          ? isOutgoing
            ? 'bg-[#50b2ff]'
            : 'bg-[#3390ec]'
          : 'bg-accent'

  const playBtnBg =
    platformId === 'whatsapp'
      ? isOutgoing
        ? 'bg-[#00a884] hover:bg-[#06cf9c] text-white'
        : 'bg-[#25d366] hover:bg-[#20ba59] text-white'
      : platformId === 'instagram'
        ? isOutgoing
          ? 'bg-white/20 hover:bg-white/30 text-white'
          : 'bg-[#e1306c] hover:bg-[#c13584] text-white'
        : platformId === 'telegram'
          ? isOutgoing
            ? 'bg-[#50b2ff] hover:bg-[#3390ec] text-white'
            : 'bg-[#3390ec] hover:bg-[#2b7bc4] text-white'
          : 'bg-accent text-white'

  const title =
    phase === 'unavailable'
      ? 'This voice note could not be played'
      : isPlaying
        ? 'Pause'
        : audioUrl
          ? 'Play voice message'
          : 'Play in the platform window'

  return (
    <div className="flex items-center gap-2.5 py-1 min-w-[210px] max-w-[250px] select-none">
      {/* Play/Pause Circle Button */}
      <button
        type="button"
        onClick={handlePlayToggle}
        title={title}
        aria-label={title}
        className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-transform active:scale-90 shadow-sm ${playBtnBg}`}
      >
        {isPlaying ? <PauseIcon size={16} /> : <PlayIcon size={16} className="ml-0.5" />}
      </button>

      {/* Waveform and Timer Column */}
      <div className="flex flex-1 flex-col gap-1 min-w-0">
        {/* Waveform Bars */}
        <div
          className={`flex h-6 items-center gap-[2.5px] ${audioUrl ? 'cursor-pointer' : 'cursor-default'}`}
          onClick={handleSeek}
        >
          {bars.map((barHeight, idx) => {
            const barFraction = idx / bars.length
            const isFilled = barFraction <= progress
            const isCurrent = Math.abs(barFraction - progress) < 0.05

            return (
              <span
                key={idx}
                style={{ height: `${Math.max(4, Math.round(barHeight * 22))}px` }}
                className={`w-[3px] rounded-full transition-colors ${
                  isFilled
                    ? accentColor
                    : isOutgoing
                      ? 'bg-white/35 dark:bg-white/30'
                      : 'bg-black/20 dark:bg-white/20'
                } ${isCurrent && isPlaying ? 'animate-pulse' : ''}`}
              />
            )
          })}
        </div>

        {/* Duration / Speed indicator line */}
        <div
          className={`flex items-center justify-between text-[10.5px] font-medium leading-none ${
            isOutgoing ? 'text-white/80' : 'text-fg-subtle'
          }`}
        >
          <div className={`flex items-center gap-1 ${phase === 'unavailable' ? 'italic' : ''}`}>
            <MicIcon size={11} className={isOutgoing ? 'text-white/70' : 'text-fg-subtle'} />
            <span>{timeDisplay}</span>
          </div>

          <button
            type="button"
            onClick={handleSpeedToggle}
            className={`rounded px-1 py-0.5 text-[9.5px] font-bold tracking-tight transition-colors ${
              isOutgoing
                ? 'bg-white/20 text-white hover:bg-white/30'
                : 'bg-surface-3 text-fg-subtle hover:bg-surface-2 hover:text-fg'
            }`}
          >
            {speed}
          </button>
        </div>
      </div>
    </div>
  )
}
