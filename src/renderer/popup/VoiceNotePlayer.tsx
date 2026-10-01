/**
 * VoiceNotePlayer — Platform-authentic interactive audio / voice note widget.
 *
 * When an `audioUrl` is provided (data URL or blob URL extracted from the
 * platform), the player uses a real HTML5 Audio element for actual playback.
 * Otherwise it runs a visual-only simulation with animated waveform bars.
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
  /** Trigger platform's native audio engine playback. */
  onPlayPlatform?: () => void
}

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

export function VoiceNotePlayer({
  platformId,
  duration = '0:18',
  isOutgoing,
  waveform,
  audioUrl,
  onPlayPlatform
}: VoiceNotePlayerProps): JSX.Element {
  const [isPlaying, setIsPlaying] = useState(false)
  const [progress, setProgress] = useState(0) // 0 to 1
  const [speed, setSpeed] = useState<'1x' | '1.5x' | '2x'>('1x')
  const [realDuration, setRealDuration] = useState<string | null>(null)
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const animFrameRef = useRef<number | null>(null)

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

    const audio = new Audio(audioUrl)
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
      setIsPlaying(false)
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
    }
  }, [audioUrl])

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

  // Simulated (visual-only) playback for when there's no audio source
  useEffect(() => {
    if (audioUrl || !isPlaying) return
    // Simulation fallback
    const rate = speed === '1x' ? 1 : speed === '1.5x' ? 1.5 : 2
    const intervalMs = 50
    const step = (intervalMs / (parsedSeconds * 1000)) * rate

    const timer = setInterval(() => {
      setProgress((prev) => {
        if (prev >= 1) {
          setIsPlaying(false)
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
      // Real local audio playback (for recorded voice notes and extracted audio)
      if (isPlaying) {
        audio.pause()
        if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current)
        setIsPlaying(false)
      } else {
        if (progress >= 1) {
          audio.currentTime = 0
          setProgress(0)
        }
        audio.playbackRate = speed === '1x' ? 1 : speed === '1.5x' ? 1.5 : 2
        audio.play().then(() => {
          setIsPlaying(true)
          startProgressLoop()
        }).catch((e) => {
          console.warn('Audio play error:', e)
          setIsPlaying(true)
        })
      }
    } else {
      // Incoming voice note: trigger WhatsApp background native audio engine
      if (onPlayPlatform) {
        onPlayPlatform()
      }
      if (progress >= 1) setProgress(0)
      setIsPlaying((prev) => !prev)
    }
  }, [audioUrl, isPlaying, progress, speed, startProgressLoop, onPlayPlatform])

  const handleSpeedToggle = useCallback((e: React.MouseEvent) => {
    e.stopPropagation()
    setSpeed((prev) => (prev === '1x' ? '1.5x' : prev === '1.5x' ? '2x' : '1x'))
  }, [])

  // Seek when clicking on the waveform
  const handleSeek = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const rect = e.currentTarget.getBoundingClientRect()
      const pos = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
      setProgress(pos)
      const audio = audioRef.current
      if (audio) {
        const dur = (audio.duration && isFinite(audio.duration) && audio.duration > 0) ? audio.duration : parsedSeconds
        audio.currentTime = pos * dur
      }
    },
    [parsedSeconds]
  )

  const displayDuration = realDuration || duration
  const totalSecs = parsedSeconds
  const currentSeconds = Math.floor(progress * totalSecs)
  const displayMin = Math.floor(currentSeconds / 60)
  const displaySec = currentSeconds % 60
  const timeDisplay = isPlaying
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

  return (
    <div className="flex items-center gap-2.5 py-1 min-w-[210px] max-w-[250px] select-none">
      {/* Play/Pause Circle Button */}
      <button
        type="button"
        onClick={handlePlayToggle}
        title={isPlaying ? 'Pause' : (audioUrl ? 'Play voice message' : 'Play (visual only)')}
        className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-transform active:scale-90 shadow-sm ${playBtnBg}`}
      >
        {isPlaying ? <PauseIcon size={16} /> : <PlayIcon size={16} className="ml-0.5" />}
      </button>

      {/* Waveform and Timer Column */}
      <div className="flex flex-1 flex-col gap-1 min-w-0">
        {/* Waveform Bars */}
        <div
          className="flex h-6 items-center gap-[2.5px] cursor-pointer"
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
          <div className="flex items-center gap-1">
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
