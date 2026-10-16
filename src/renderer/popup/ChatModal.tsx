/**
 * ChatModal — The High-Fidelity, Platform-Authentic Mini-Chat View.
 *
 * Implements pixel-perfect platform themes (WhatsApp wallpaper & emerald tails,
 * Instagram sunset gradient & pill bubbles, Telegram sky blue), full quoted-reply
 * workflow (click reply -> quoted draft bar -> contextual dispatch), message
 * editing and deletion driven through the platform's own UI, interactive voice
 * notes with soundwave visualizers, quick reactions, and drag support.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useMemo, type MouseEvent } from 'react'
import type { ChatMessage, PlatformId, QuotedMessage, SearchResult } from '@shared/types'
import { Avatar } from '../shared/Avatar'
import { PlatformIcon } from '../shared/PlatformIcon'
import {
  SendIcon,
  SpinnerIcon,
  OpenIcon,
  CloseIcon,
  ImageIcon,
  MicIcon,
  SmileIcon,
  ChevronDownIcon,
  SearchIcon,
  ArrowBackIcon,
  AlertIcon,
  EditIcon,
  TrashIcon
} from '../shared/icons'
import { usePopupStore } from './store'
import { ChatBubble } from './ChatBubble'
import { QuotedReplyBanner } from './QuotedReplyBanner'
import { MessageMenu, type MenuAnchor } from './MessageMenu'

interface ChatModalProps {
  chat: SearchResult
  onBack: () => void
  onClose: () => void
}

/** Platform specific color palettes and wallpaper patterns for the chat theme. */
const THEME_BY_PLATFORM: Record<
  PlatformId,
  {
    headerGlow: string
    headerBorder: string
    badgeBg: string
    chatBgDark: string
    chatBgLight: string
    wallpaperClass: string
    accentColor: string
    platformName: string
    composerBorder: string
  }
> = {
  whatsapp: {
    headerGlow: 'from-emerald-600/20 via-emerald-600/5 to-transparent',
    headerBorder: 'border-emerald-500/25',
    badgeBg: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/25',
    chatBgDark: 'bg-[#0b141a]',
    chatBgLight: 'bg-[#efeae2]',
    wallpaperClass: 'sp-wa-wallpaper',
    accentColor: '#00a884',
    platformName: 'WhatsApp',
    composerBorder: 'focus-within:border-[#00a884]'
  },
  instagram: {
    headerGlow: 'from-purple-600/20 via-pink-600/10 to-transparent',
    headerBorder: 'border-pink-500/25',
    badgeBg: 'bg-pink-500/15 text-pink-600 dark:text-pink-400 border-pink-500/25',
    chatBgDark: 'bg-[#000000]',
    chatBgLight: 'bg-[#ffffff]',
    wallpaperClass: '',
    accentColor: '#e1306c',
    platformName: 'Instagram',
    composerBorder: 'focus-within:border-pink-500'
  },
  telegram: {
    headerGlow: 'from-sky-600/20 via-sky-600/5 to-transparent',
    headerBorder: 'border-sky-500/25',
    badgeBg: 'bg-sky-500/15 text-sky-600 dark:text-sky-400 border-sky-500/25',
    chatBgDark: 'bg-[#0e1621]',
    chatBgLight: 'bg-[#e5edf3]',
    wallpaperClass: '',
    accentColor: '#3390ec',
    platformName: 'Telegram',
    composerBorder: 'focus-within:border-sky-500'
  },
  discord: {
    headerGlow: 'from-indigo-600/20 via-indigo-600/5 to-transparent',
    headerBorder: 'border-indigo-500/25',
    badgeBg: 'bg-indigo-500/15 text-indigo-400 border-indigo-500/25',
    chatBgDark: 'bg-[#313338]',
    chatBgLight: 'bg-[#f2f3f5]',
    wallpaperClass: '',
    accentColor: '#5865F2',
    platformName: 'Discord',
    composerBorder: 'focus-within:border-indigo-500'
  },
  slack: {
    headerGlow: 'from-amber-600/20 via-amber-600/5 to-transparent',
    headerBorder: 'border-amber-500/25',
    badgeBg: 'bg-amber-500/15 text-amber-500 border-amber-500/25',
    chatBgDark: 'bg-[#1a1d21]',
    chatBgLight: 'bg-[#ffffff]',
    wallpaperClass: '',
    accentColor: '#4A154B',
    platformName: 'Slack',
    composerBorder: 'focus-within:border-amber-500'
  }
}

// Module-level in-memory message cache for instantaneous 0ms conversation opening
const localThreadCache = new Map<string, ChatMessage[]>()
// Module-level audio URL cache so recorded voice notes always remain playable
const localAudioMap = new Map<string, { url: string; dataUrl: string; duration: string; timestamp: number }>()
// Module-level media URL cache to preserve image thumbnails seamlessly across background polls
const localMediaMap = new Map<string, string>()

/**
 * The microphone stream, opened once per open conversation and reused.
 *
 * Starting a recording used to mean opening a capture device first, every single
 * time: on Windows that is a WASAPI device init, and each note stopped its own
 * stream the moment it finished so the next one paid for it again. That wait sat
 * directly behind the mic button — the "takes too long to start up" the user
 * sees. Holding the stream makes the device already-live by the time anyone
 * reaches the button.
 *
 * Released when the conversation closes rather than kept for the app's lifetime:
 * a microphone held open while SyncPaws sits idle keeps the OS recording
 * indicator lit, and that is not a thing to do for the sake of a warm cache.
 */
let warmMicStream: MediaStream | null = null
let warmMicPromise: Promise<MediaStream> | null = null

/** A live microphone stream, opening one only when the warm one has gone. */
function acquireMicStream(): Promise<MediaStream> {
  if (warmMicStream && warmMicStream.getAudioTracks().some((t) => t.readyState === 'live')) {
    return Promise.resolve(warmMicStream)
  }
  if (!warmMicPromise) {
    // `echoCancellation`/`noiseSuppression` are off deliberately: both make the
    // browser run a calibration pass on the device before the first sample, and
    // neither helps a recording that is not a live call.
    warmMicPromise = navigator.mediaDevices
      .getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true } })
      .then((stream) => {
        warmMicStream = stream
        return stream
      })
      .finally(() => {
        warmMicPromise = null
      })
  }
  return warmMicPromise
}

/**
 * Open the microphone ahead of time — but only where the user has already
 * granted it.
 *
 * The permission gate is the point. Opening a capture device unprompted would
 * make a permission dialog appear the moment someone taps a chat, before they
 * have shown any intention of recording; a warm cache is not worth asking for
 * something the user did not ask for. Once the permission *is* granted, the
 * prompt is behind us and the device can be brought up quietly.
 */
async function prewarmMicStream(): Promise<void> {
  if (warmMicStream) return
  try {
    const status = await navigator.permissions.query({ name: 'microphone' as PermissionName })
    if (status.state !== 'granted') return
  } catch {
    // No Permissions API for this origin — say nothing and open on demand.
    return
  }
  try {
    await acquireMicStream()
  } catch {
    // No device, or it disappeared between the check and the open. Not worth
    // reporting: recording opens one itself and reports its own failure.
  }
}

function releaseMicStream(): void {
  warmMicStream?.getTracks().forEach((track) => track.stop())
  warmMicStream = null
}

/**
 * Peak sample amplitude below which a recording counts as silence — 0.1% of full
 * scale. Room tone alone sits orders of magnitude above it, so this catches a
 * recorder that received no audio at all rather than judging how loudly someone
 * spoke. Mirrors the threshold the platform adapters apply before sending.
 */
const SILENT_PEAK = 0.001

/**
 * The loudest sample in a recorded clip, or `null` when it cannot be decoded.
 *
 * There is no cheaper way to tell a working recording from an empty one. As bytes
 * a silent clip is not smaller, shorter or otherwise distinguishable: it has a
 * duration, it decodes, it uploads, and the platform renders it as a voice note
 * with a waveform and a play button that plays nothing. Measuring the peak is what
 * lets this app notice before it sends anything.
 */
async function peakOf(blob: Blob): Promise<number | null> {
  try {
    const Ctor =
      window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!Ctor) return null
    const bytes = await blob.arrayBuffer()
    const ctx = new Ctor()
    try {
      const buffer = await ctx.decodeAudioData(bytes)
      if (!buffer || !buffer.duration) return null
      // Every channel: a clip can be silent on one and audible on the other.
      let peak = 0
      for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
        const data = buffer.getChannelData(ch)
        for (let i = 0; i < data.length; i++) {
          const v = data[i] < 0 ? -data[i] : data[i]
          if (v > peak) peak = v
        }
      }
      return peak
    } finally {
      void ctx.close()
    }
  } catch {
    return null
  }
}

function getInitialCachedMessages(cacheKey: string): ChatMessage[] {
  if (localThreadCache.has(cacheKey)) {
    const cached = localThreadCache.get(cacheKey)!
    for (const m of cached) {
      if (m.mediaUrl) localMediaMap.set(m.id, m.mediaUrl)
    }
    return cached
  }
  try {
    const raw = localStorage.getItem(`syncpaws_tc_${cacheKey}`) || sessionStorage.getItem(`syncpaws_tc_${cacheKey}`)
    if (raw) {
      const parsed = JSON.parse(raw) as ChatMessage[]
      if (Array.isArray(parsed) && parsed.length > 0) {
        for (const m of parsed) {
          if (m.mediaUrl) localMediaMap.set(m.id, m.mediaUrl)
        }
        localThreadCache.set(cacheKey, parsed)
        return parsed
      }
    }
  } catch {
    // ignore
  }
  return []
}

function setCachedMessages(cacheKey: string, msgs: ChatMessage[]): void {
  localThreadCache.set(cacheKey, msgs)
  for (const m of msgs) {
    if (m.mediaUrl) localMediaMap.set(m.id, m.mediaUrl)
  }
  try {
    localStorage.setItem(`syncpaws_tc_${cacheKey}`, JSON.stringify(msgs.slice(-80)))
    sessionStorage.setItem(`syncpaws_tc_${cacheKey}`, JSON.stringify(msgs.slice(-80)))
  } catch {
    // ignore
  }
}

// Quick reaction emoji list
const QUICK_EMOJIS = ['❤️', '👍', '😂', '🔥', '😮', '👏', '🙏', '💯']

/**
 * How long an already-dispatched optimistic bubble stays on screen while waiting for
 * the platform DOM to echo it back. Long enough to cover a slow web client, short
 * enough that a text mismatch cannot leave a permanent duplicate.
 */
const RECONCILE_GRACE_MS = 12_000

/** How far back in the thread an echo of a just-sent message could plausibly be. */
const ECHO_SEARCH_WINDOW = 12

/** Exact text equality for reconciliation, tolerant of whitespace and trailing time badges. */
function isSameMessageText(a: string, b: string): boolean {
  const normalize = (s: string): string =>
    (s || '')
      .replace(/(?:[\s\u00A0\u202F]|\b)?\d{1,2}:\d{2}(?:[\s\u00A0\u202F]*[AP]M)?\s*$/i, '')
      .replace(/(?:[\s\u00A0\u202F]|\b)?\d{1,2}[\s\u00A0\u202F]*[AP]M\s*$/i, '')
      .replace(/\s+/g, ' ')
      .trim()
  const left = normalize(a)
  return left.length > 0 && left === normalize(b)
}

export function ChatModal({ chat, onBack, onClose }: ChatModalProps): JSX.Element {
  const cacheKey = `${chat.platformId}:${chat.chatId}`

  /**
   * Read the thread cache exactly once per mount. Reading it on every render made
   * `loadMessages` change identity as messages arrived, which tore down and rebuilt
   * the 1.2s poll interval — and every restart fired another pair of forced scrolls.
   */
  const initialCachedRef = useRef<ChatMessage[] | null>(null)
  if (initialCachedRef.current === null) {
    initialCachedRef.current = getInitialCachedMessages(cacheKey)
  }
  const initialCached = initialCachedRef.current

  const [messages, setMessages] = useState<ChatMessage[]>(initialCached)
  const [loading, setLoading] = useState(initialCached.length === 0)
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [replyingTo, setReplyingTo] = useState<QuotedMessage | null>(null)
  /**
   * The message being rewritten, if any. Held as the whole message rather than an
   * id so the edit bar can show what is being changed and the composer can be
   * seeded with its current text.
   */
  const [editing, setEditing] = useState<ChatMessage | null>(null)
  /** The message whose hover menu is open, with the chevron rect it hangs off. */
  const [menuFor, setMenuFor] = useState<{ message: ChatMessage; anchor: MenuAnchor } | null>(null)
  /** The message awaiting a delete confirmation. */
  const [confirmDelete, setConfirmDelete] = useState<ChatMessage | null>(null)
  /**
   * The message currently being deleted. The bubble stays in the thread, dimmed,
   * until the platform confirms — a delete that appears to work and then
   * reappears is worse than a short wait.
   */
  const [deletingId, setDeletingId] = useState<string | null>(null)
  /** Message id whose Copy just succeeded, for the menu's confirmation tick. */
  const [copiedId, setCopiedId] = useState<string | null>(null)
  /** Why the last edit/delete did not happen. Cleared on the next attempt. */
  const [actionError, setActionError] = useState<string | null>(null)
  const [showScrollBottom, setShowScrollBottom] = useState(false)
  const [searchFilter, setSearchFilter] = useState('')
  const [showSearch, setShowSearch] = useState(false)
  const [showEmojiTray, setShowEmojiTray] = useState(false)
  const [fullscreenImage, setFullscreenImage] = useState<string | null>(null)
  const [imageZoom, setImageZoom] = useState(1)
  const [imagePan, setImagePan] = useState({ x: 0, y: 0 })
  const [isRecording, setIsRecording] = useState(false)
  const [isStartingRecording, setIsStartingRecording] = useState(false)
  const [recordingTime, setRecordingTime] = useState(0)
  const isImagePanningRef = useRef(false)
  const imagePanStartRef = useRef({ x: 0, y: 0 })
  const mediaRecorderRef = useRef<MediaRecorder | null>(null)
  const audioChunksRef = useRef<Blob[]>([])
  const recordingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const recordingTimeRef = useRef(0)
  const isStartingRecordingRef = useRef(false)

  const clipboardImage = usePopupStore((s) => s.clipboardImage)
  const theme = THEME_BY_PLATFORM[chat.platformId] || THEME_BY_PLATFORM.whatsapp

  const messagesEndRef = useRef<HTMLDivElement>(null)
  const scrollContainerRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const isMountedRef = useRef(true)
  const typingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const prevCountRef = useRef(initialCached.length)
  /** First message id last rendered, so prepended history is distinguishable. */
  const firstMsgIdRef = useRef<string | undefined>(messages[0]?.id)
  /** Feed height before the last render, to measure what was added above. */
  const prevScrollHeightRef = useRef(0)
  /** True while the feed is parked at (or within 120px of) the newest message. */
  const isAtBottomRef = useRef(true)
  /** Ignore scroll events emitted while our own smooth scroll is still travelling. */
  const programmaticUntilRef = useRef(0)
  /**
   * Serializes outbound platform automation. All send paths drive the same remote
   * composer, so they must not interleave — but the UI must never wait on them.
   * Chaining here keeps the input live for back-to-back sends.
   */
  const sendQueueRef = useRef<Promise<void>>(Promise.resolve())
  /**
   * True while a background poll is still in flight. Without this the 1.2s interval
   * simply stacked: a scrape that took 2s left two, then three, then four requests
   * queued against the same page, and each one delayed the send the user was
   * actually waiting on.
   */
  const pollBusyRef = useRef(false)
  /**
   * How many sends are queued or running. Polls stand down entirely for their
   * duration — the reconciliation loads fired right after each send are the only
   * reads a send needs, and every other one is pure contention.
   */
  const sendBusyRef = useRef(0)

  // Dragging state for header
  const isDraggingRef = useRef(false)
  const dragStartPosRef = useRef({ x: 0, y: 0 })

  /**
   * The one and only scroll mechanism. The previous implementation drove the
   * container with `scrollTo({ top: scrollHeight + 2000 })` *and* called
   * `scrollIntoView` on a sentinel div — two overlapping smooth animations racing
   * on the same element, which is exactly what made the thread bounce up and down.
   */
  const scrollToBottom = useCallback((smooth = false) => {
    const el = scrollContainerRef.current
    if (!el) return
    if (smooth) {
      programmaticUntilRef.current = Date.now() + 600
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
    } else {
      el.scrollTop = el.scrollHeight
    }
    isAtBottomRef.current = true
  }, [])

  // Track scroll position: drives the floating jump button and auto-scroll gating.
  const handleScroll = useCallback(() => {
    const el = scrollContainerRef.current
    if (!el) return
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight
    const isUp = distanceFromBottom > 120
    // A smooth scroll reports intermediate positions on its way down. Honouring those
    // would let a message arriving mid-animation cancel the follow and strand the feed.
    if (Date.now() >= programmaticUntilRef.current) {
      isAtBottomRef.current = !isUp
    }
    setShowScrollBottom(isUp)
  }, [])

  const isContactTyping = useMemo(() => {
    return messages.some((m) => m.isTyping)
  }, [messages])

  const handleDraftChange = useCallback((val: string) => {
    setDraft(val)
    if (val.trim()) {
      void window.syncpaws.sendTyping({ platformId: chat.platformId, chatId: chat.chatId, isTyping: true })
      if (typingTimerRef.current) clearTimeout(typingTimerRef.current)
      typingTimerRef.current = setTimeout(() => {
        void window.syncpaws.sendTyping({ platformId: chat.platformId, chatId: chat.chatId, isTyping: false })
      }, 3000)
    }
  }, [chat.platformId, chat.chatId])

  const loadMessages = useCallback(async (isBackgroundPoll = false) => {
    // A background poll is never worth queueing behind another poll, and never
    // worth putting in front of a send. Skipping one costs nothing: the next tick
    // is 1.2s away and the thread already shows current content.
    if (isBackgroundPoll && (pollBusyRef.current || sendBusyRef.current > 0)) return
    if (isBackgroundPoll) pollBusyRef.current = true
    if (!isBackgroundPoll && initialCached.length === 0) setLoading(true)
    try {
      const msgs = await window.syncpaws.getChatMessages({
        platformId: chat.platformId,
        chatId: chat.chatId,
        limit: 35
      })
      if (isMountedRef.current && msgs) {
        setMessages((prev) => {
          if (msgs.length === 0) return prev

          // Locally recorded clips for this conversation, oldest first. Each keeps
          // its own key: a clip's identity is the note it was recorded for, and the
          // fallback below has to be able to say which clips it has already placed.
          const cachedAudios = Array.from(localAudioMap.entries())
            .filter(([k]) => k.startsWith(cacheKey))
            .map(([key, value]) => ({ key, ...value }))
            .sort((a, b) => a.timestamp - b.timestamp)

          const merged = [...msgs]

          // Attach cached media URLs (images / voice notes) so they never flicker or vanish on polls
          for (const m of merged) {
            if (m.mediaUrl) {
              localMediaMap.set(m.id, m.mediaUrl)
            } else {
              const knownMedia = localMediaMap.get(m.id) || prev.find((p) => p.id === m.id)?.mediaUrl
              if (knownMedia) {
                m.mediaUrl = knownMedia
                localMediaMap.set(m.id, knownMedia)
              }
            }
          }

          // Retain all pending local/optimistic messages that aren't yet echoed back by the platform.
          const localMessages = prev.filter(
            (m) =>
              (m.id.startsWith('opt-') || m.id.startsWith('vn-')) &&
              (!m.timestamp || Date.now() - m.timestamp < RECONCILE_GRACE_MS || m.status === 'sending')
          )

          // Ids the platform had already shown us before this scrape. An echo of a message
          // we just sent is by definition NEW, so requiring novelty stops an identical
          // earlier message ("ok" sent twice) from absorbing the pending bubble.
          const previouslyKnownIds = new Set(
            prev.filter((m) => !m.id.startsWith('opt-') && !m.id.startsWith('vn-')).map((m) => m.id)
          )
          // One scraped message can only ever be the echo of a single pending bubble.
          const claimed = new Set<number>()

          for (const loc of localMessages) {
            // Only the tail of the thread can hold something we just sent.
            const searchFrom = Math.max(0, merged.length - ECHO_SEARCH_WINDOW)
            let matchIdx = -1
            for (let i = merged.length - 1; i >= searchFrom; i--) {
              const cand = merged[i]
              if (claimed.has(i) || !cand.isOutgoing || previouslyKnownIds.has(cand.id)) continue
              // EXACT text match or media match.
              const isEcho =
                loc.type === 'voice'
                  ? cand.type === 'voice' &&
                    (!loc.audioDuration || !cand.audioDuration || loc.audioDuration === cand.audioDuration)
                  : loc.type === 'image' || loc.mediaUrl
                    ? (cand.type === 'image' || Boolean(cand.mediaUrl))
                    : isSameMessageText(cand.text, loc.text)
              if (isEcho) {
                matchIdx = i
                break
              }
            }

            if (matchIdx >= 0) {
              claimed.add(matchIdx)
              // Echo found — carry local-only playback data across, then let the optimistic
              // bubble retire in favour of the real one.
              if (loc.mediaUrl) {
                merged[matchIdx].mediaUrl = loc.mediaUrl
                localMediaMap.set(merged[matchIdx].id, loc.mediaUrl)
                // Re-file the recording under the id the platform gave this message.
                // The optimistic bubble that owned this key is retiring in favour of
                // the real one, and letting the key retire with it left the clip
                // reachable only by the timestamp fallback below — a guess, made
                // every poll, for a link that was known exactly right here.
                const own = localAudioMap.get(`${cacheKey}:${loc.id}`)
                if (own) localAudioMap.set(`${cacheKey}:${merged[matchIdx].id}`, own)
              }
              if (loc.audioDuration && (!merged[matchIdx].audioDuration || merged[matchIdx].audioDuration === '0:18')) {
                merged[matchIdx].audioDuration = loc.audioDuration
              }
              if (loc.replyTo && !merged[matchIdx].replyTo) {
                merged[matchIdx].replyTo = loc.replyTo
              }
            } else {
              // Not echoed yet — keep the bubble on screen exactly where the user saw it.
              merged.push(loc)
            }
          }

          // Attach a locally recorded clip to the outgoing bubble it belongs to.
          //
          // Deliberately *after* the reconcile pass above, so identity wins: a clip
          // that was matched to its echo there is already on the bubble and in the
          // cache under the echo's id, and `m.mediaUrl` short-circuits this. What is
          // left are the bubbles that match could not reach — a note recorded before
          // this popup opened, or one whose echo only turned up after the optimistic
          // bubble retired.
          //
          // The previous version paired by *position*: `cachedAudios[i]` against the
          // i-th outgoing voice in the thread. Those are the same note only when every
          // voice note in the chat was recorded here, in that order, with nothing
          // sent from another device in between. Whenever they diverge it puts one
          // recording's audio under another message — the user's own words on the
          // wrong bubble. So the fallback matches on the clip's own timestamp, spends
          // each clip at most once, and leaves a bubble alone rather than guess.
          const placedRecordings = new Set<string>()
          for (const m of merged) {
            if (m.type !== 'voice' || !m.isOutgoing || m.mediaUrl) continue
            // The clip's own key first: while the optimistic bubble is still on
            // screen its id *is* the key the recorder filed it under. The data URL
            // is preferred over the blob URL it was filed alongside — see the note
            // where the recorder stores it.
            const filed = localAudioMap.get(`${cacheKey}:${m.id}`)
            const exact = filed?.dataUrl || filed?.url || localMediaMap.get(m.id)
            if (exact) {
              m.mediaUrl = exact
              localMediaMap.set(m.id, exact)
              continue
            }
            // ±2 minutes: the scraped timestamp is minute-granular and the local one
            // is exact, so this is tight enough to tell two notes apart and loose
            // enough to survive the rounding.
            const sentAt = m.timestamp
            const byTime = sentAt
              ? cachedAudios.find(
                  (c) => !placedRecordings.has(c.key) && Math.abs(c.timestamp - sentAt) <= 120_000
                )
              : undefined
            if (byTime) {
              placedRecordings.add(byTime.key)
              // Same preference as the exact-key path above: this is the copy that
              // outlives the window, and the timestamp fallback exists precisely for
              // the bubbles that had to wait it out.
              const playable = byTime.dataUrl || byTime.url
              m.mediaUrl = playable
              localMediaMap.set(m.id, playable)
              if (!m.audioDuration || m.audioDuration === '0:18') m.audioDuration = byTime.duration
            }
          }

          // NO re-sorting here. The scraper already returns messages in authoritative order.
          // Prevent unnecessary re-renders & layout shifts if messages are unchanged
          if (
            prev.length === merged.length &&
            prev.every(
              (m, i) =>
                m.id === merged[i]?.id &&
                m.status === merged[i]?.status &&
                m.text === merged[i]?.text &&
                m.isOutgoing === merged[i]?.isOutgoing &&
                m.mediaUrl === merged[i]?.mediaUrl
            )
          ) {
            return prev
          }

          setCachedMessages(cacheKey, merged)
          return merged
        })
      }
    } catch {
      /* degrade silently */
    } finally {
      if (isBackgroundPoll) pollBusyRef.current = false
      if (isMountedRef.current && !isBackgroundPoll) {
        setLoading(false)
        setTimeout(() => scrollToBottom(false), 20)
        setTimeout(() => scrollToBottom(false), 80)
      }
    }
  }, [chat.platformId, chat.chatId, cacheKey, initialCached.length, scrollToBottom])

  // Track latest message ID so genuinely new content can trigger a scroll
  const lastMsgIdRef = useRef<string | undefined>(messages[messages.length - 1]?.id)

  /**
   * Single auto-scroll effect, gated on the user already being at the bottom —
   * WhatsApp never yanks you down while you are reading history, it just offers the
   * jump-to-latest button. There were previously two effects doing this, one of them
   * with `showScrollBottom` in its dependency array, so scrolling changed state which
   * re-ran the effect which scrolled again: a self-feeding loop.
   */
  useEffect(() => {
    const latestId = messages[messages.length - 1]?.id
    const grew = messages.length > prevCountRef.current
    const tailChanged = latestId !== lastMsgIdRef.current
    prevCountRef.current = messages.length
    lastMsgIdRef.current = latestId
    if (!grew && !tailChanged) return
    if (isAtBottomRef.current) scrollToBottom(true)
  }, [messages, scrollToBottom])

  /**
   * Keep a reader who has scrolled up on the message they were reading when
   * older history is prepended above them.
   *
   * The adapter reads a chat's history back in batches over several seconds, and
   * each batch arrives as messages *in front of* what is already on screen. A
   * user parked at the bottom never notices — the effect above re-anchors them —
   * but one who has scrolled up would have the thread jump under them once per
   * batch. The height the new content added is exactly how far their view has to
   * move to stay on the same message.
   *
   * Keyed on the *first* id rather than on the list growing, because the two
   * cases need opposite treatment: an appended message also grows the list, and
   * there the browser is already doing the right thing by leaving `scrollTop`
   * alone.
   */
  useLayoutEffect(() => {
    const el = scrollContainerRef.current
    const firstId = messages[0]?.id
    const prepended = firstId !== undefined && firstId !== firstMsgIdRef.current
    firstMsgIdRef.current = firstId

    if (!el) return
    const previousHeight = prevScrollHeightRef.current
    prevScrollHeightRef.current = el.scrollHeight

    if (!prepended || isAtBottomRef.current || previousHeight === 0) return
    const addedAbove = el.scrollHeight - previousHeight
    if (addedAbove > 0) el.scrollTop += addedAbove
  }, [messages])

  useEffect(() => {
    isMountedRef.current = true
    void loadMessages(false)
    setTimeout(() => scrollToBottom(false), 30)
    setTimeout(() => scrollToBottom(false), 120)

    // Live background polling every 1.2s
    const timer = setInterval(() => {
      void loadMessages(true)
    }, 1200)

    requestAnimationFrame(() => inputRef.current?.focus())

    // Bring the capture device up while the user is still reading the thread, so
    // the mic button responds immediately rather than after a device open.
    void prewarmMicStream()

    return () => {
      isMountedRef.current = false
      clearInterval(timer)
      if (typingTimerRef.current) clearTimeout(typingTimerRef.current)
      if (recordingTimerRef.current) clearInterval(recordingTimerRef.current)
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        mediaRecorderRef.current.stop()
      }
      releaseMicStream()
    }
  }, [loadMessages])

  // Auto-scroll on new message arrivals is handled by the single effect above.
  // A second effect here used to duplicate that work with `showScrollBottom` in its
  // deps, which turned every scroll into another scroll.

  // Window drag handler on header
  const handleMouseDown = useCallback((e: MouseEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button, input, a')) return
    isDraggingRef.current = true
    dragStartPosRef.current = { x: e.screenX, y: e.screenY }

    const onMouseMove = (ev: globalThis.MouseEvent): void => {
      if (!isDraggingRef.current) return
      const dx = ev.screenX - dragStartPosRef.current.x
      const dy = ev.screenY - dragStartPosRef.current.y
      if (Math.abs(dx) > 0 || Math.abs(dy) > 0) {
        dragStartPosRef.current = { x: ev.screenX, y: ev.screenY }
        void window.syncpaws.movePopup(dx, dy)
      }
    }

    const onMouseUp = (): void => {
      isDraggingRef.current = false
      window.removeEventListener('mousemove', onMouseMove)
      window.removeEventListener('mouseup', onMouseUp)
    }

    window.addEventListener('mousemove', onMouseMove)
    window.addEventListener('mouseup', onMouseUp)
  }, [])

  // Send message handler (includes quoted reply context if active)
  const handleSend = useCallback(() => {
    const text = draft.trim()
    if (!text) return

    // Saving an edit is not a send. It takes the composer's text and rewrites the
    // message the user chose instead of appending anything to the thread — no
    // optimistic bubble, because the message is already on screen and only its
    // text is changing.
    if (editing) {
      const target = editing
      setDraft('')
      setEditing(null)
      setShowEmojiTray(false)
      setActionError(null)
      // Nothing to do, and nothing to explain: the text is what it already was.
      if (text === target.text.trim()) return

      sendBusyRef.current++
      sendQueueRef.current = sendQueueRef.current
        .then(async () => {
          try {
            const result = await window.syncpaws.editMessage({
              platformId: chat.platformId,
              chatId: chat.chatId,
              messageId: target.id,
              text
            })
            if (result.ok) {
              setMessages((prev) => {
                const next = prev.map((m) => (m.id === target.id ? { ...m, text, edited: true } : m))
                setCachedMessages(cacheKey, next)
                return next
              })
            } else {
              setActionError(result.error || 'Could not edit that message.')
            }
          } catch {
            setActionError('Could not edit that message.')
          } finally {
            sendBusyRef.current = Math.max(0, sendBusyRef.current - 1)
          }
          setTimeout(() => void loadMessages(true), 150)
        })
        .catch(() => {
          /* never let one failed edit wedge the queue */
        })
      return
    }

    setDraft('')
    const stagedReply = replyingTo
    setReplyingTo(null)
    setShowEmojiTray(false)

    const optimisticId = `opt-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
    const optimisticMsg: ChatMessage = {
      id: optimisticId,
      text,
      isOutgoing: true,
      type: 'text',
      timestamp: Date.now(),
      status: 'sending',
      replyTo: stagedReply || undefined
    }

    setMessages((prev) => {
      const next = [...prev, optimisticMsg]
      setCachedMessages(cacheKey, next)
      return next
    })
    // Sending always parks you at the newest message, as WhatsApp does.
    scrollToBottom(false)

    const markStatus = (status: ChatMessage['status']): void => {
      if (!isMountedRef.current) return
      setMessages((prev) => {
        const updated: ChatMessage[] = prev.map((m) => (m.id === optimisticId ? { ...m, status } : m))
        setCachedMessages(cacheKey, updated)
        return updated
      })
    }

    // Dispatch behind the queue so the composer stays usable immediately. The bubble is
    // already on screen; it carries its own 'sending' tick until the platform confirms.
    // The busy count is raised *now*, not inside the queued task: a poll tick landing in
    // the gap between enqueue and execution would otherwise reach the page first and the
    // send would wait behind a full scrape.
    sendBusyRef.current++
    sendQueueRef.current = sendQueueRef.current
      .then(async () => {
        try {
          const results = await window.syncpaws.sendText(
            [{ platformId: chat.platformId, chatId: chat.chatId, name: chat.name }],
            text
          )
          void window.syncpaws.sendTyping({
            platformId: chat.platformId,
            chatId: chat.chatId,
            isTyping: false
          })
          markStatus(results.every((r) => r.ok) ? 'sent' : 'failed')
        } catch {
          markStatus('failed')
        } finally {
          // Released before the reconciles below are scheduled, so they still run.
          sendBusyRef.current = Math.max(0, sendBusyRef.current - 1)
        }
        // Reconcile promptly instead of waiting out the 1.2s poll, so the real bubble
        // takes over invisibly rather than after a visible beat.
        setTimeout(() => void loadMessages(true), 150)
        setTimeout(() => void loadMessages(true), 700)
      })
      .catch(() => {
        /* never let one failed send wedge the queue (the lock is already released) */
      })
  }, [draft, replyingTo, editing, chat, cacheKey, scrollToBottom, loadMessages])

  /**
   * Retract a message.
   *
   * Deliberately routed through the same queue as sends: every one of these
   * drives the platform's own page, and two of them interleaving would have one
   * open a menu while the other was typing into a composer.
   *
   * The bubble is not removed until the platform says it is gone. The adapter
   * only reports success on evidence, so by the time this runs the message
   * really has disappeared on the other end — which is exactly why the wait is
   * worth it rather than removing it optimistically and putting it back.
   */
  const performDelete = useCallback(
    (msg: ChatMessage) => {
      setConfirmDelete(null)
      setActionError(null)
      setDeletingId(msg.id)

      // Own messages offer the wider delete, someone else's only ever the local one.
      const forEveryone = msg.isOutgoing

      sendBusyRef.current++
      sendQueueRef.current = sendQueueRef.current
        .then(async () => {
          try {
            const result = await window.syncpaws.deleteMessage({
              platformId: chat.platformId,
              chatId: chat.chatId,
              messageId: msg.id,
              forEveryone
            })
            if (result.ok) {
              setMessages((prev) => {
                const next = prev.filter((m) => m.id !== msg.id)
                setCachedMessages(cacheKey, next)
                return next
              })
            } else {
              setActionError(result.error || 'Could not delete that message.')
            }
          } catch {
            setActionError('Could not delete that message.')
          } finally {
            setDeletingId(null)
            sendBusyRef.current = Math.max(0, sendBusyRef.current - 1)
          }
          // Reconcile so the thread matches the platform, whichever way it went.
          setTimeout(() => void loadMessages(true), 150)
        })
        .catch(() => {
          /* never let one failed delete wedge the queue */
        })
    },
    [chat, cacheKey, loadMessages]
  )

  // Send clipboard image
  const handleSendImage = useCallback(() => {
    if (!clipboardImage || sending) return
    setSending(true)
    setShowEmojiTray(false)

    const optimisticId = `opt-img-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
    const optimisticMsg: ChatMessage = {
      id: optimisticId,
      text: '📷 [Photo]',
      isOutgoing: true,
      type: 'image',
      mediaUrl: clipboardImage.dataUrl,
      timestamp: Date.now(),
      status: 'sending'
    }

    if (clipboardImage.dataUrl) {
      localMediaMap.set(optimisticId, clipboardImage.dataUrl)
    }

    setMessages((prev) => {
      const next = [...prev, optimisticMsg]
      setCachedMessages(cacheKey, next)
      return next
    })
    scrollToBottom(false)

    const markStatus = (status: ChatMessage['status']): void => {
      if (!isMountedRef.current) return
      setMessages((prev) => {
        const updated: ChatMessage[] = prev.map((m) => (m.id === optimisticId ? { ...m, status } : m))
        setCachedMessages(cacheKey, updated)
        return updated
      })
    }

    sendBusyRef.current++
    sendQueueRef.current = sendQueueRef.current
      .then(async () => {
        try {
          const results = await window.syncpaws.sendClipboard(
            [{ platformId: chat.platformId, chatId: chat.chatId, name: chat.name }],
            // The very bytes the optimistic bubble above is showing. Main used to
            // re-read the OS clipboard when this landed, so the picture on the
            // user's screen and the picture in the message were two independent
            // reads of something the user can change at any moment.
            clipboardImage
          )
          markStatus(results.every((r) => r.ok) ? 'sent' : 'failed')
        } catch {
          markStatus('failed')
        } finally {
          sendBusyRef.current = Math.max(0, sendBusyRef.current - 1)
          if (isMountedRef.current) setSending(false)
        }
        setTimeout(() => void loadMessages(true), 300)
        setTimeout(() => void loadMessages(true), 1000)
      })
      .catch(() => {
        if (isMountedRef.current) setSending(false)
      })
  }, [clipboardImage, sending, chat, cacheKey, scrollToBottom, loadMessages])

  const startRecording = useCallback(async () => {
    if (isStartingRecordingRef.current || isRecording) return
    isStartingRecordingRef.current = true
    setIsStartingRecording(true)
    try {
      if (recordingTimerRef.current) {
        clearInterval(recordingTimerRef.current)
        recordingTimerRef.current = null
      }
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        try { mediaRecorderRef.current.stop() } catch {}
      }

      // The stream is the warm one wherever there is one; see `acquireMicStream`.
      const stream = await acquireMicStream()
      if (!isMountedRef.current) return

      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/ogg;codecs=opus')
          ? 'audio/ogg;codecs=opus'
          : 'audio/webm'
      const recorder = new MediaRecorder(stream, { mimeType })
      audioChunksRef.current = []
      recordingTimeRef.current = 0

      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) audioChunksRef.current.push(e.data)
      }

      recorder.onstop = () => {
        const actualMime = recorder.mimeType || mimeType || 'audio/webm'
        const blob = new Blob(audioChunksRef.current, { type: actualMime })
        const durSecs = Math.max(1, recordingTimeRef.current)
        const m = Math.floor(durSecs / 60)
        const s = durSecs % 60
        const durStr = `${m}:${s < 10 ? '0' : ''}${s}`

        const optimisticId = `vn-${Date.now()}`

        void (async () => {
          // Measure what was actually captured before promising anything. A
          // recording with no audio in it is byte-for-byte indistinguishable from
          // a good one downstream — same container, same duration, decodes and
          // uploads happily — so the only place it can be caught is here, and the
          // only thing worth doing about it is refusing to send it.
          const peak = blob.size > 0 ? await peakOf(blob) : null
          if (peak === null || peak < SILENT_PEAK) {
            // The warm stream is the prime suspect. `acquireMicStream` holds one
            // capture device open for the whole conversation, and a device that
            // has gone quiet does not necessarily mark its track as ended — the
            // stream still reports itself `live`, so every later recording on it
            // is silence too. Dropping it costs one device open on the next
            // attempt and is what stops one bad recording from becoming all of
            // them.
            releaseMicStream()
            if (!isMountedRef.current) return
            setMessages((prev) => [
              ...prev,
              {
                id: optimisticId,
                text:
                  peak === null
                    ? '🎤 Recording failed — nothing was captured'
                    : '🎤 Silent recording — no audio was captured, please try again',
                isOutgoing: true,
                type: 'text',
                timestamp: Date.now(),
                status: 'failed'
              }
            ])
            scrollToBottom(true)
            return
          }

          const url = URL.createObjectURL(blob)
          const vnMsg: ChatMessage = {
            id: optimisticId,
            text: '🎤 Voice message',
            isOutgoing: true,
            type: 'voice',
            audioDuration: durStr,
            mediaUrl: url,
            timestamp: Date.now(),
            status: 'sending'
          }
          if (!isMountedRef.current) return
          localAudioMap.set(`${cacheKey}:${optimisticId}`, { url, dataUrl: '', duration: durStr, timestamp: Date.now() })
          setMessages((prev) => [...prev, vnMsg])
          scrollToBottom(true)

          // Convert audio blob to data URL and send as real audio file to the platform
          const reader = new FileReader()
          reader.onloadend = async () => {
            const dataUrl = reader.result as string
            localAudioMap.set(`${cacheKey}:${optimisticId}`, { url, dataUrl, duration: durStr, timestamp: Date.now() })
            // From here on the bubble points at the data URL, not the blob URL.
            //
            // They are the same audio, and the blob URL is the better one to *start*
            // with — it costs nothing to mint and the bubble has to appear the
            // instant the user releases the mic. But it is also tied to this
            // document and this window: the recording has to survive being carried
            // across to the platform's echo of the message (the copy that stays on
            // screen once the optimistic bubble retires), and it has to survive that
            // echo turning up late, or not at all. A data URL is the same string
            // everywhere and for as long as the thread is on screen, so the note
            // keeps playing from SyncPaws whatever happens to the blob — which is
            // what "I can hear it, they can hear it, but I can't play it back here"
            // was: the only copy of the audio went down with the bubble.
            if (isMountedRef.current) {
              setMessages((prev) =>
                prev.map((m) => (m.id === optimisticId ? { ...m, mediaUrl: url || dataUrl } : m))
              )
            }
            // Outside the mounted-check, unlike the re-render above: these maps
            // outlive the component on purpose, so a modal that closes and reopens
            // mid-send still finds the clip when it next reconciles.
            localMediaMap.set(optimisticId, dataUrl)
            sendBusyRef.current++
            sendQueueRef.current = sendQueueRef.current
              .then(async () => {
                try {
                  const results = await window.syncpaws.sendVoiceNote(
                    [{ platformId: chat.platformId, chatId: chat.chatId, name: chat.name }],
                    dataUrl,
                    durStr
                  )
                  const ok = results.every((r) => r.ok)
                  if (isMountedRef.current) {
                    setMessages((prev) =>
                      prev.map((m) => (m.id === optimisticId ? { ...m, status: ok ? 'sent' : 'failed' } : m))
                    )
                  }
                  setTimeout(() => void loadMessages(true), 800)
                } catch {
                  if (isMountedRef.current) {
                    setMessages((prev) =>
                      prev.map((m) => (m.id === optimisticId ? { ...m, status: 'failed' } : m))
                    )
                  }
                  // Read the thread back even on a reported failure. A voice note is
                  // sent by releasing the mic, so a throw here describes our own
                  // confirmation step at least as often as it describes WhatsApp —
                  // and a note that did go is sitting in the chat either way. Without
                  // this the only witness is the ✕ we just drew, which is how a
                  // delivered message ends up looking unsent indefinitely.
                  setTimeout(() => void loadMessages(true), 800)
                } finally {
                  sendBusyRef.current = Math.max(0, sendBusyRef.current - 1)
                }
              })
              .catch(() => {
                /* never let one failed send wedge the queue */
              })
          }
          reader.readAsDataURL(blob)
        })()

        // Deliberately *not* stopping the tracks: the stream stays warm so the next
        // note in this conversation skips the device open entirely. It is released
        // when the conversation closes — see `releaseMicStream`.
      }

      recorder.start(100) // collect data every 100ms
      mediaRecorderRef.current = recorder
      setIsRecording(true)
      setRecordingTime(0)
      recordingTimeRef.current = 0

      recordingTimerRef.current = setInterval(() => {
        recordingTimeRef.current += 1
        setRecordingTime((prev) => prev + 1)
      }, 1000)
    } catch {
      // Mic permission denied or unavailable
    } finally {
      isStartingRecordingRef.current = false
      setIsStartingRecording(false)
    }
  }, [chat, scrollToBottom, isRecording])

  const stopRecording = useCallback(() => {
    isStartingRecordingRef.current = false
    setIsStartingRecording(false)
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop()
    }
    if (recordingTimerRef.current) {
      clearInterval(recordingTimerRef.current)
      recordingTimerRef.current = null
    }
    setIsRecording(false)
  }, [])

  // Reply trigger from ChatBubble action
  const handleStartReply = useCallback((msg: ChatMessage) => {
    setReplyingTo({
      id: msg.id,
      senderName: msg.senderName || (msg.isOutgoing ? 'You' : chat.name),
      text: msg.text,
      isOutgoing: msg.isOutgoing,
      mediaType: msg.type
    })
    inputRef.current?.focus()
  }, [chat.name])

  // React to a message
  const handleReact = useCallback((msg: ChatMessage, emoji: string) => {
    setMessages((prev) =>
      prev.map((m) => {
        if (m.id !== msg.id) return m
        const current = m.reactions || []
        const hasReacted = current.some((r) => r.emoji === emoji && r.isMine)
        let updated
        if (hasReacted) {
          updated = current
            .map((r) => (r.emoji === emoji ? { ...r, count: (r.count || 1) - 1, isMine: false } : r))
            .filter((r) => (r.count || 0) > 0)
        } else {
          const match = current.find((r) => r.emoji === emoji)
          if (match) {
            updated = current.map((r) =>
              r.emoji === emoji ? { ...r, count: (r.count || 1) + 1, isMine: true } : r
            )
          } else {
            updated = [...current, { emoji, count: 1, isMine: true }]
          }
        }
        return { ...m, reactions: updated }
      })
    )
  }, [])

  /**
   * Open the per-message menu. Optimistic bubbles are excluded: they exist only
   * in this renderer and have no row on the platform yet, so there is nothing
   * for a delete or an edit to act on.
   */
  const handleOpenMenu = useCallback((msg: ChatMessage, anchor: MenuAnchor) => {
    if (msg.id.startsWith('opt-')) return
    setActionError(null)
    setMenuFor({ message: msg, anchor })
  }, [])

  const closeMenu = useCallback(() => {
    setMenuFor(null)
    setCopiedId(null)
  }, [])

  const handleMenuReply = useCallback(
    (msg: ChatMessage) => {
      closeMenu()
      handleStartReply(msg)
    },
    [closeMenu, handleStartReply]
  )

  const handleMenuCopy = useCallback((msg: ChatMessage) => {
    if (!msg.text) {
      setMenuFor(null)
      return
    }
    void navigator.clipboard.writeText(msg.text)
    setCopiedId(msg.id)
    // Hold the menu open just long enough to show the tick, then get out of the way.
    setTimeout(() => {
      setCopiedId((current) => (current === msg.id ? null : current))
      setMenuFor((current) => (current?.message.id === msg.id ? null : current))
    }, 700)
  }, [])

  /**
   * Start editing a message.
   *
   * The composer is seeded with the message's current text rather than cleared,
   * because an edit almost always starts from what is already there — and
   * because an empty box would make "I meant to change one word" mean retyping
   * the whole thing.
   */
  const handleMenuEdit = useCallback(
    (msg: ChatMessage) => {
      closeMenu()
      setReplyingTo(null)
      setEditing(msg)
      setDraft(msg.text)
      setShowEmojiTray(false)
      requestAnimationFrame(() => inputRef.current?.focus())
    },
    [closeMenu]
  )

  const handleMenuDelete = useCallback(
    (msg: ChatMessage) => {
      closeMenu()
      setConfirmDelete(msg)
    },
    [closeMenu]
  )

  const cancelEdit = useCallback(() => {
    setEditing(null)
    setDraft('')
  }, [])

  // Filter messages for live search
  const filteredMessages = useMemo(() => {
    if (!searchFilter.trim()) return messages
    const q = searchFilter.toLowerCase()
    return messages.filter(
      (m) =>
        m.text.toLowerCase().includes(q) ||
        (m.senderName && m.senderName.toLowerCase().includes(q))
    )
  }, [messages, searchFilter])

  return (
    <div className="flex h-[500px] w-[390px] flex-col overflow-hidden rounded-2xl bg-surface text-fg shadow-2xl ring-1 ring-inset ring-line/80 select-none animate-in zoom-in-95 duration-150">
      {/* Draggable Header */}
      <div
        onMouseDown={handleMouseDown}
        className={`relative flex cursor-move items-center justify-between border-b ${theme.headerBorder} bg-gradient-to-b ${theme.headerGlow} px-3 py-2.5 backdrop-blur-lg z-10`}
      >
        <div className="flex items-center gap-2 min-w-0">
          {/* Back button */}
          <button
            type="button"
            onClick={onBack}
            title="Back to search (Esc)"
            className="flex h-7 w-7 items-center justify-center rounded-full text-fg-muted transition-colors hover:bg-surface-3 hover:text-fg active:scale-95"
          >
            <ArrowBackIcon size={16} />
          </button>

          <Avatar
            name={chat.name}
            platformId={chat.platformId}
            avatarUrl={chat.avatarUrl}
            presence={chat.presence}
            size={36}
          />

          <div className="min-w-0 max-w-[170px]">
            <div className="truncate text-[14.5px] font-bold tracking-tight text-fg flex items-center gap-1.5">
              <span className="truncate">{chat.name}</span>
            </div>
            <div className="flex items-center gap-1 truncate text-[11px] text-fg-subtle">
              <PlatformIcon platformId={chat.platformId} size={12} />
              {isContactTyping ? (
                <span className="truncate font-semibold text-emerald-500 dark:text-emerald-400 animate-pulse">
                  typing…
                </span>
              ) : (
                <span className="truncate">
                  {chat.username ? `@${chat.username}` : theme.platformName}
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {/* Search in chat */}
          <button
            type="button"
            onClick={() => setShowSearch((prev) => !prev)}
            title="Search in conversation"
            className={`flex h-7 w-7 items-center justify-center rounded-full transition-colors ${
              showSearch ? 'bg-accent text-white' : 'text-fg-muted hover:bg-surface-3 hover:text-fg'
            }`}
          >
            <SearchIcon size={14} />
          </button>

          {/* Open full app */}
          <button
            type="button"
            onClick={() => {
              void window.syncpaws.openChat({ platformId: chat.platformId, chatId: chat.chatId })
              onClose()
            }}
            title={`Open full ${theme.platformName}`}
            className="flex h-7 w-7 items-center justify-center rounded-full text-fg-muted transition-colors hover:bg-surface-3 hover:text-fg"
          >
            <OpenIcon size={14} />
          </button>

          {/* Close */}
          <button
            type="button"
            onClick={onClose}
            title="Close"
            className="flex h-7 w-7 items-center justify-center rounded-full text-fg-muted transition-colors hover:bg-surface-3 hover:text-fg"
          >
            <CloseIcon size={14} />
          </button>
        </div>
      </div>

      {/* Optional Search Filter Bar */}
      {showSearch && (
        <div className="flex items-center gap-2 border-b border-line bg-surface-2 px-3 py-1.5 text-xs animate-in slide-in-from-top-1 duration-150">
          <SearchIcon size={13} className="text-fg-subtle shrink-0" />
          <input
            value={searchFilter}
            onChange={(e) => setSearchFilter(e.target.value)}
            placeholder="Search in this chat…"
            className="w-full bg-transparent text-[13px] text-fg placeholder:text-fg-subtle focus:outline-none"
            autoFocus
          />
          {searchFilter && (
            <button
              type="button"
              onClick={() => setSearchFilter('')}
              className="text-fg-subtle hover:text-fg"
            >
              <CloseIcon size={12} />
            </button>
          )}
        </div>
      )}

      {/* Message Feed with Platform Authentic Background */}
      <div
        ref={scrollContainerRef}
        onScroll={handleScroll}
        className={`sp-scroll relative flex-1 overflow-y-auto px-3.5 py-3 space-y-2 select-text ${theme.chatBgLight} dark:${theme.chatBgDark}`}
      >
        {/* Subtle WhatsApp Wallpaper Pattern Overlay */}
        {chat.platformId === 'whatsapp' && (
          <div className="pointer-events-none absolute inset-0 opacity-[0.035] dark:opacity-[0.06] bg-repeat bg-[radial-gradient(#25d366_1px,transparent_1px)] [background-size:16px_16px]" />
        )}

        {loading && messages.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 py-xl text-fg-subtle">
            <SpinnerIcon size={24} />
            <span className="text-micro font-medium">Loading conversation…</span>
          </div>
        ) : filteredMessages.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 px-md py-lg text-center select-none">
            <Avatar
              name={chat.name}
              platformId={chat.platformId}
              avatarUrl={chat.avatarUrl}
              size={58}
            />
            <div>
              <div className="text-[16px] font-bold text-fg">{chat.name}</div>
              <div className="text-micro text-fg-subtle mt-0.5">
                {chat.username ? `@${chat.username}` : theme.platformName}
              </div>
            </div>
            <div className="max-w-[240px] rounded-xl bg-surface-2/80 dark:bg-surface-3/80 px-3.5 py-2.5 text-micro leading-snug text-fg-subtle border border-line/60 mt-1 shadow-sm">
              Send a message or voice note below. It delivers straight to their {theme.platformName}.
            </div>
          </div>
        ) : (
          <>
            {/* Date Separator Pill */}
            <div className="flex justify-center my-2 sticky top-1 z-10 select-none">
              <span className="rounded-full bg-surface-2/90 dark:bg-[#1f2c34]/90 px-3 py-0.5 text-[10.5px] font-bold tracking-tight text-fg-subtle border border-line/50 shadow-sm backdrop-blur">
                TODAY
              </span>
            </div>

            {filteredMessages.map((msg) => (
              <ChatBubble
                key={msg.id}
                message={msg}
                platformId={chat.platformId}
                contactName={chat.name}
                onReply={handleStartReply}
                onReact={handleReact}
                onOpenMenu={handleOpenMenu}
                menuOpen={menuFor?.message.id === msg.id}
                deleting={deletingId === msg.id}
                editing={editing?.id === msg.id}
                onOpenMedia={(msg) => {
                  if (msg.mediaUrl) {
                    setImageZoom(1)
                    setImagePan({ x: 0, y: 0 })
                    setFullscreenImage(msg.mediaUrl)
                  }
                }}
                onPlayVoiceNote={(msg) => {
                  // Handed back to the player, not discarded: it is the only thing
                  // that knows whether anything was actually audible, and it is
                  // what turns a silent no-op into a visible failure. On a note
                  // whose bytes the adapter already shipped, nothing is called
                  // here at all — the player has the audio and plays it itself.
                  return window.syncpaws.playVoiceNote({
                    platformId: chat.platformId,
                    chatId: chat.chatId,
                    messageId: msg.id,
                    text: msg.text
                  })
                }}
              />
            ))}

            {/* Live Typing Indicator Bubble in Feed */}
            {isContactTyping && (
              <div className="flex items-start py-1 animate-in fade-in zoom-in-95 duration-150">
                <div className="flex items-center gap-1.5 rounded-2xl rounded-tl-xs bg-white dark:bg-[#202c33] px-3.5 py-2.5 shadow-xs border border-black/5 dark:border-white/5">
                  <span className="h-2 w-2 rounded-full bg-fg-subtle/70 animate-bounce [animation-delay:-0.3s]" />
                  <span className="h-2 w-2 rounded-full bg-fg-subtle/70 animate-bounce [animation-delay:-0.15s]" />
                  <span className="h-2 w-2 rounded-full bg-fg-subtle/70 animate-bounce" />
                </div>
              </div>
            )}
          </>
        )}
        <div ref={messagesEndRef} />

        {/* Scroll-To-Bottom Floating Button.
            The wrapper is deliberately zero-height with its vertical margin killed:
            the button used to sit in the scroll flow, so every toggle changed
            scrollHeight and visibly nudged the thread. */}
        {showScrollBottom && (
          <div className="pointer-events-none sticky bottom-2 z-20 flex h-0 justify-end !mt-0">
            <button
              type="button"
              onClick={() => scrollToBottom(true)}
              title="Scroll to latest"
              className="pointer-events-auto flex h-8 w-8 -translate-y-full items-center justify-center rounded-full bg-surface-2 dark:bg-surface-3 text-fg shadow-lg border border-line transition-transform active:scale-95 animate-in fade-in zoom-in-90 duration-100"
            >
              <ChevronDownIcon size={16} />
            </button>
          </div>
        )}
      </div>

      {/* Quoted Reply Staged Bar above Composer */}
      {replyingTo && (
        <QuotedReplyBanner
          platformId={chat.platformId}
          reply={replyingTo}
          isComposerDraft
          onCancel={() => setReplyingTo(null)}
        />
      )}

      {/* Editing Staged Bar — the same slot as the reply bar, because it is the
          same kind of thing: something staged above the composer that changes
          what submitting will do. */}
      {editing && (
        <div className="flex items-center gap-2 border-l-[3px] border-accent bg-surface-2 px-3 py-1.5">
          <EditIcon size={14} className="shrink-0 text-accent" />
          <div className="min-w-0 flex-1">
            <div className="text-[11px] font-bold leading-tight text-accent">Editing message</div>
            <div className="truncate text-[11.5px] leading-tight text-fg-subtle">{editing.text}</div>
          </div>
          <button
            type="button"
            onClick={cancelEdit}
            title="Cancel edit"
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-fg-subtle transition-colors hover:bg-surface-3 hover:text-fg"
          >
            <CloseIcon size={12} />
          </button>
        </div>
      )}

      {/* Edit / delete failure. Sits above the composer rather than in a toast,
          because the thing that failed is right there and the reason belongs
          next to it. */}
      {actionError && (
        <div className="flex items-start gap-2 border-t border-[#ff453a]/25 bg-[#ff453a]/10 px-3 py-1.5">
          <AlertIcon size={13} className="mt-0.5 shrink-0 text-[#ff453a]" />
          <span className="min-w-0 flex-1 text-[11.5px] leading-snug text-fg">{actionError}</span>
          <button
            type="button"
            onClick={() => setActionError(null)}
            title="Dismiss"
            className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-fg-subtle transition-colors hover:bg-surface-3 hover:text-fg"
          >
            <CloseIcon size={11} />
          </button>
        </div>
      )}

      {/* Emoji Quick Tray */}
      {showEmojiTray && (
        <div className="flex items-center justify-between border-t border-line bg-surface-2 px-3 py-1.5 text-lg animate-in slide-in-from-bottom-1 duration-100">
          <div className="flex items-center gap-2 overflow-x-auto sp-scroll py-0.5">
            {QUICK_EMOJIS.map((emoji) => (
              <button
                key={emoji}
                type="button"
                onClick={() => {
                  setDraft((prev) => prev + emoji)
                  inputRef.current?.focus()
                }}
                className="rounded-full p-1 transition-transform hover:scale-125 active:scale-95"
              >
                {emoji}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => setShowEmojiTray(false)}
            className="text-fg-subtle hover:text-fg ml-2 text-xs"
          >
            <CloseIcon size={13} />
          </button>
        </div>
      )}

      {/* Live Message Composer */}
      <div className="border-t border-line bg-surface/95 dark:bg-[#16161a]/95 px-3 py-2.5 backdrop-blur-md">
        <div className="flex items-center gap-2">
          {/* Emoji Tray Toggle Button */}
          <button
            type="button"
            onClick={() => setShowEmojiTray((prev) => !prev)}
            title="Add emoji"
            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-colors ${
              showEmojiTray ? 'bg-accent/20 text-accent' : 'text-fg-subtle hover:bg-surface-2 hover:text-fg'
            }`}
          >
            <SmileIcon size={19} />
          </button>

          {/* Screenshot / Image Button */}
          {clipboardImage && (
            <button
              type="button"
              onClick={() => void handleSendImage()}
              disabled={sending}
              title="Send clipboard screenshot"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-accent/15 text-accent transition-all hover:bg-accent/25 active:scale-95 shadow-sm ring-1 ring-inset ring-accent/30"
            >
              <ImageIcon size={17} />
            </button>
          )}

          {/* Voice Note Record Button */}
          <button
            type="button"
            disabled={isStartingRecording}
            onClick={() => {
              if (isRecording) {
                stopRecording()
              } else {
                void startRecording()
              }
            }}
            title={
              isStartingRecording
                ? 'Connecting microphone…'
                : isRecording
                  ? 'Stop recording'
                  : 'Record voice note'
            }
            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-all active:scale-95 ${
              isRecording
                ? 'bg-red-500 text-white shadow-lg shadow-red-500/30 animate-pulse'
                : isStartingRecording
                  ? 'bg-red-500/20 text-red-500 ring-2 ring-red-500 animate-pulse'
                  : 'text-fg-muted hover:bg-surface-2 hover:text-accent'
            }`}
          >
            {isRecording ? (
              <span className="h-3.5 w-3.5 rounded-sm bg-white" />
            ) : isStartingRecording ? (
              <span className="h-3.5 w-3.5 rounded-full border-2 border-red-500 border-t-transparent animate-spin" />
            ) : (
              <MicIcon size={18} />
            )}
          </button>

          {/* Text Input Pill or Recording Indicator */}
          {isRecording ? (
            <div className="flex h-10 flex-1 items-center gap-2.5 rounded-full bg-red-500/10 dark:bg-red-500/15 px-3.5 ring-1 ring-inset ring-red-500/30 transition-all animate-in fade-in duration-150">
              <span className="h-2.5 w-2.5 rounded-full bg-red-500 animate-pulse shrink-0" />
              <span className="text-[14px] font-mono font-semibold text-red-500 dark:text-red-400">
                {Math.floor(recordingTime / 60)}:{String(recordingTime % 60).padStart(2, '0')}
              </span>
              <span className="text-[12px] text-fg-subtle truncate">Recording…</span>
            </div>
          ) : isStartingRecording ? (
            <div className="flex h-10 flex-1 items-center gap-2.5 rounded-full bg-red-500/10 dark:bg-red-500/15 px-3.5 ring-1 ring-inset ring-red-500/30 transition-all animate-in fade-in duration-150">
              <span className="h-2.5 w-2.5 rounded-full bg-red-500 animate-ping shrink-0" />
              <span className="text-[13px] font-medium text-red-500 dark:text-red-400">Starting microphone…</span>
            </div>
          ) : (
            <div
              className={`flex h-10 flex-1 items-center gap-2 rounded-full bg-surface-2 dark:bg-[#202026] px-3.5 ring-1 ring-inset ring-line/80 focus-within:ring-2 focus-within:ring-accent transition-all shadow-inner`}
            >
              <input
                ref={inputRef}
                value={draft}
                onChange={(e) => handleDraftChange(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault()
                    handleSend()
                  } else if (e.key === 'Escape') {
                    e.preventDefault()
                    if (fullscreenImage) setFullscreenImage(null)
                    else if (editing) cancelEdit()
                    else if (replyingTo) setReplyingTo(null)
                    else if (showEmojiTray) setShowEmojiTray(false)
                    else onBack()
                  }
                }}
                placeholder={
                  editing
                    ? 'Edit message…'
                    : replyingTo
                      ? `Reply to ${replyingTo.senderName || 'message'}…`
                      : `Message ${chat.name}…`
                }
                className="min-w-0 flex-1 bg-transparent text-[14px] leading-none text-fg placeholder:text-fg-subtle focus:outline-none"
                spellCheck
                autoComplete="off"
              />
            </div>
          )}

          {/* Send Action Button */}
          <button
            type="button"
            onClick={() => handleSend()}
            disabled={!draft.trim()}
            aria-label="Send message"
            title="Send message"
            className={[
              'flex h-10 w-10 shrink-0 items-center justify-center rounded-full transition-all active:scale-95 shadow-md',
              !draft.trim()
                ? 'cursor-not-allowed bg-surface-3 text-fg-subtle opacity-50'
                : 'bg-accent text-white hover:brightness-110 shadow-product opacity-100'
            ].join(' ')}
          >
            <SendIcon size={17} />
          </button>
        </div>
      </div>

      {/* Fullscreen Interactive Zoom & Pan Lightbox */}
      {fullscreenImage && (
        <div 
          className="absolute inset-0 z-50 flex flex-col items-center justify-between bg-black/95 backdrop-blur-md animate-in fade-in duration-150 select-none"
          onClick={(e) => {
            if ((e.target as HTMLElement).tagName !== 'IMG' && !(e.target as HTMLElement).closest('button, .lightbox-controls')) {
              setFullscreenImage(null)
            }
          }}
          onWheel={(e) => {
            e.preventDefault()
            const delta = e.deltaY < 0 ? 0.3 : -0.3
            setImageZoom((prev) => {
              const next = Math.max(1, Math.min(4, Number((prev + delta).toFixed(2))))
              if (next === 1) setImagePan({ x: 0, y: 0 })
              return next
            })
          }}
        >
          {/* Top Bar Controls */}
          <div className="lightbox-controls flex w-full items-center justify-between px-3.5 py-2.5 bg-gradient-to-b from-black/80 to-transparent z-20">
            <div className="flex items-center gap-1.5 text-xs text-white/80 font-medium">
              <span className="bg-white/10 px-2 py-0.5 rounded-full text-[11px] font-mono">
                {Math.round(imageZoom * 100)}%
              </span>
              <span className="text-[10px] text-white/50">Scroll / click to zoom</span>
            </div>
            
            <div className="flex items-center gap-1.5">
              {/* Zoom Out Button */}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation()
                  setImageZoom((z) => {
                    const next = Math.max(1, z - 0.5)
                    if (next === 1) setImagePan({ x: 0, y: 0 })
                    return next
                  })
                }}
                disabled={imageZoom <= 1}
                title="Zoom Out"
                className="flex h-7 w-7 items-center justify-center rounded-full bg-white/10 text-white hover:bg-white/20 disabled:opacity-30 disabled:hover:bg-white/10 transition-all text-sm font-bold"
              >
                −
              </button>

              {/* Reset Zoom Button */}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation()
                  setImageZoom(1)
                  setImagePan({ x: 0, y: 0 })
                }}
                title="Reset Zoom (100%)"
                className="flex h-7 px-2 items-center justify-center rounded-full bg-white/10 text-white hover:bg-white/20 transition-all text-[10.5px] font-semibold"
              >
                1x
              </button>

              {/* Zoom In Button */}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation()
                  setImageZoom((z) => Math.min(4, z + 0.5))
                }}
                disabled={imageZoom >= 4}
                title="Zoom In"
                className="flex h-7 w-7 items-center justify-center rounded-full bg-white/10 text-white hover:bg-white/20 disabled:opacity-30 disabled:hover:bg-white/10 transition-all text-sm font-bold"
              >
                +
              </button>

              {/* Close Button */}
              <button 
                type="button"
                className="flex h-7 w-7 items-center justify-center rounded-full bg-white/15 text-white hover:bg-white/30 hover:scale-105 transition-all ml-1"
                onClick={(e) => { e.stopPropagation(); setFullscreenImage(null) }}
                title="Close (Esc)"
              >
                <CloseIcon size={14} />
              </button>
            </div>
          </div>

          {/* Interactive Image Viewport */}
          <div 
            className="flex-1 w-full flex items-center justify-center overflow-hidden relative cursor-grab active:cursor-grabbing"
            onMouseDown={(e) => {
              if (imageZoom <= 1) return
              isImagePanningRef.current = true
              imagePanStartRef.current = { x: e.clientX - imagePan.x, y: e.clientY - imagePan.y }
            }}
            onMouseMove={(e) => {
              if (!isImagePanningRef.current || imageZoom <= 1) return
              setImagePan({
                x: e.clientX - imagePanStartRef.current.x,
                y: e.clientY - imagePanStartRef.current.y
              })
            }}
            onMouseUp={() => { isImagePanningRef.current = false }}
            onMouseLeave={() => { isImagePanningRef.current = false }}
          >
            <img 
              src={fullscreenImage} 
              alt="Fullscreen view" 
              style={{
                transform: `scale(${imageZoom}) translate(${imagePan.x / imageZoom}px, ${imagePan.y / imageZoom}px)`,
                transition: isImagePanningRef.current ? 'none' : 'transform 0.15s ease-out'
              }}
              onClick={(e) => {
                e.stopPropagation()
                setImageZoom((prev) => {
                  if (prev >= 3) {
                    setImagePan({ x: 0, y: 0 })
                    return 1
                  }
                  return prev + 1
                })
              }}
              className="max-h-[82%] max-w-[88%] object-contain rounded-lg shadow-2xl select-none"
              draggable={false}
            />
          </div>

          {/* Bottom Hint */}
          <div className="lightbox-controls pb-3 text-center text-[10.5px] text-white/40">
            Click image to zoom in • Drag to pan when zoomed
          </div>
        </div>
      )}

      {/* Per-message menu. Fixed-positioned, so it lives outside the scrolling
          feed — inside it, the scroller's overflow would clip the menu. */}
      {menuFor && (
        <MessageMenu
          message={menuFor.message}
          platformId={chat.platformId}
          anchor={menuFor.anchor}
          copied={copiedId === menuFor.message.id}
          onReply={() => handleMenuReply(menuFor.message)}
          onCopy={() => handleMenuCopy(menuFor.message)}
          onEdit={() => handleMenuEdit(menuFor.message)}
          onDelete={() => handleMenuDelete(menuFor.message)}
          onClose={closeMenu}
        />
      )}

      {/* Delete confirmation. The last thing between the user and something that
          cannot be undone, so it names the message and the exact consequence. */}
      {confirmDelete && (
        <div className="absolute inset-0 z-40 flex items-end justify-center bg-black/25 p-sm backdrop-blur-[2px]">
          <div className="w-full rounded-xl bg-surface p-sm text-fg shadow-popup ring-1 ring-inset ring-line/60">
            <p className="pb-xs text-fine font-semibold">
              {confirmDelete.isOutgoing ? 'Delete for everyone?' : 'Delete for me?'}
            </p>
            <p className="max-h-16 overflow-hidden text-micro leading-snug text-fg-subtle">
              {confirmDelete.text || 'This message'}
            </p>
            <p className="pt-xs text-micro leading-snug text-fg-subtle">
              {confirmDelete.isOutgoing
                ? 'It will be removed for you and for everyone else in this chat. This cannot be undone.'
                : 'It will be removed from SyncPaws and your WhatsApp. Other people keep their copy.'}
            </p>
            <div className="flex items-center justify-end gap-xs pt-sm">
              <button
                type="button"
                onClick={() => setConfirmDelete(null)}
                className="rounded-pill px-md py-1.5 text-fine font-medium text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => performDelete(confirmDelete)}
                className="flex items-center gap-xs rounded-pill bg-[#ff453a] px-md py-1.5 text-fine font-semibold text-white transition-opacity hover:opacity-90"
              >
                <TrashIcon size={13} />
                Delete
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
