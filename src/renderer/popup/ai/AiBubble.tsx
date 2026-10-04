/**
 * AiBubble — High-fidelity message bubble component for the unified AI thread.
 *
 * Renders distinct Provider + Model badges (with provider color dots), markdown content,
 * syntax-highlighted code blocks with copy action, and timestamps.
 */
import { useState, useMemo, memo } from 'react'
import type { AiAttachment, AiMessage } from '@shared/types'
import { formatTime } from '../../shared/format'
import { CopyIcon, CheckIcon, FileIcon, DownloadIcon, LoaderIcon } from '../../shared/icons'

const PROVIDER_INFO: Record<string, { name: string; color: string }> = {
  chatgpt: { name: 'ChatGPT', color: '#10a37f' },
  claude: { name: 'Claude', color: '#d97706' },
  gemini: { name: 'Gemini', color: '#0284c7' },
  openai: { name: 'GPT (API)', color: '#10a37f' },
  anthropic: { name: 'Claude (API)', color: '#d97706' },
  google: { name: 'Gemini (API)', color: '#0284c7' },
  openrouter: { name: 'OpenRouter', color: '#8b5cf6' }
}

interface AiBubbleProps {
  message: AiMessage
  isStreaming?: boolean
}

export const AiBubble = memo(function AiBubble({
  message,
  isStreaming = false
}: AiBubbleProps): JSX.Element {
  const [copied, setCopied] = useState(false)
  const isUser = message.role === 'user'
  const timeDisplay = message.createdAt ? formatTime(message.createdAt) : ''

  const provider = message.providerId ? PROVIDER_INFO[message.providerId] : undefined
  const providerName = provider?.name ?? (message.providerId ? message.providerId.toUpperCase() : 'AI')
  const providerColor = provider?.color ?? '#6366f1'
  const modelLabel = message.modelId ?? ''

  const handleCopy = (): void => {
    if (message.content) {
      void navigator.clipboard.writeText(message.content)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    }
  }

  return (
    <div
      className={`group flex w-full flex-col py-1.5 ${
        isUser ? 'items-end' : 'items-start'
      }`}
    >
      {/* Mid-Thread Provider Handoff Indicator */}
      {!isUser && message.handoffFrom && (
        <div className="mb-2 flex items-center gap-1.5 rounded-lg bg-surface-2/80 px-2.5 py-1 text-micro text-fg-muted ring-1 ring-line/50 select-none">
          <span className="text-[12px]">🔀</span>
          <span>
            Handed off from{' '}
            <strong className="text-fg font-medium">
              {PROVIDER_INFO[message.handoffFrom]?.name ?? message.handoffFrom}
            </strong>{' '}
            with shared SyncPaws memory
          </span>
        </div>
      )}

      {/* Assistant Header Badge: Provider + Model + Timestamp */}
      {!isUser && (
        <div className="mb-1 flex items-center gap-1.5 pl-1 text-micro text-fg-subtle">
          <span
            className="h-2 w-2 rounded-full shadow-2xs shrink-0"
            style={{ backgroundColor: providerColor }}
          />
          <span className="font-semibold text-fg">{providerName}</span>
          {modelLabel && (
            <>
              <span className="text-fg-subtle">·</span>
              <span className="font-mono text-fg-muted truncate max-w-[200px]">{modelLabel}</span>
            </>
          )}
          {timeDisplay && (
            <>
              <span className="text-fg-subtle">·</span>
              <span>{timeDisplay}</span>
            </>
          )}
        </div>
      )}

      {/* Message Bubble Container */}
      <div
        className={`relative max-w-[88%] rounded-2xl px-3.5 py-2.5 shadow-xs transition-shadow ${
          isUser
            ? 'bg-accent text-white rounded-br-xs'
            : 'bg-surface text-fg rounded-tl-xs ring-1 ring-line/60'
        }`}
      >
        {/* Content Rendered with Markdown */}
        <div className={`text-fine leading-relaxed select-text ${isUser ? 'text-white' : 'text-fg'}`}>
          <MarkdownRenderer content={message.content} isUser={isUser} />
          {isStreaming && (
            <span className="inline-block h-3.5 w-1.5 ml-1 bg-accent animate-pulse rounded-full align-middle" />
          )}
        </div>

        {/* Files the turn offered */}
        {!isUser && message.attachments && message.attachments.length > 0 && (
          <div className="mt-2 flex flex-col gap-1.5">
            {message.attachments.map((file, index) => (
              <AttachmentChip
                key={`${file.url}-${index}`}
                providerId={message.providerId ?? ''}
                attachment={file}
              />
            ))}
          </div>
        )}

        {/* User Timestamp */}
        {isUser && timeDisplay && (
          <div className="mt-1 flex justify-end text-[10px] text-white/70 select-none">
            <span>{timeDisplay}</span>
          </div>
        )}

        {/* Copy Button on Hover */}
        {!isUser && message.content && (
          <button
            type="button"
            onClick={handleCopy}
            title="Copy message"
            className="absolute right-2 top-2 rounded-md bg-surface-2/80 p-1 text-fg-subtle opacity-0 backdrop-blur-sm transition-opacity hover:text-fg group-hover:opacity-100 border border-line/40"
          >
            {copied ? <CheckIcon size={12} className="text-emerald-500" /> : <CopyIcon size={12} />}
          </button>
        )}
      </div>
    </div>
  )
})

/**
 * One file an AI reply offered, with the action that saves it.
 *
 * The chip states what it is doing at every step — idle, saving, saved, failed —
 * because the alternative is a button that looks like it did nothing. A failure
 * shows the reason the main process gave rather than a generic error: "ask for
 * it again" is actionable, "download failed" is not.
 */
function AttachmentChip({
  providerId,
  attachment
}: {
  providerId: string
  attachment: AiAttachment
}): JSX.Element {
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle')
  const [detail, setDetail] = useState('')

  const handleDownload = async (): Promise<void> => {
    if (state === 'saving') return
    setState('saving')
    setDetail('')
    try {
      const result = await window.syncpaws.ai.downloadFile({
        providerId,
        url: attachment.url,
        name: attachment.name
      })
      if (result.ok) {
        setState('saved')
        // The provider's own save flow owns the destination, so there is no path
        // to show — saying so is better than inventing one.
        setDetail(result.viaProvider ? 'Saved via the AI' : 'Saved to Downloads')
      } else {
        setState('failed')
        setDetail(result.error || 'Could not save that file.')
      }
    } catch {
      setState('failed')
      setDetail('Could not save that file.')
    }
  }

  const failed = state === 'failed'

  return (
    <div
      className={`flex items-center gap-2 rounded-lg border px-2 py-1.5 text-micro ${
        failed ? 'border-[#ff453a]/40 bg-[#ff453a]/5' : 'border-line/60 bg-surface-2'
      }`}
    >
      <FileIcon size={14} className={failed ? 'text-[#ff453a] shrink-0' : 'text-accent shrink-0'} />
      <div className="min-w-0 flex-1">
        <div className="truncate font-medium text-fg" title={attachment.name}>
          {attachment.name}
        </div>
        {detail && (
          <div className={`truncate ${failed ? 'text-[#ff453a]' : 'text-fg-subtle'}`}>{detail}</div>
        )}
      </div>
      <button
        type="button"
        onClick={() => void handleDownload()}
        disabled={state === 'saving'}
        title={`Download ${attachment.name}`}
        aria-label={`Download ${attachment.name}`}
        className={`flex shrink-0 items-center gap-1 rounded-md px-1.5 py-1 transition-colors ${
          failed
            ? 'text-[#ff453a] hover:bg-[#ff453a]/10'
            : 'text-fg-muted hover:bg-surface-3 hover:text-fg'
        }`}
      >
        {state === 'saving' ? (
          <LoaderIcon size={13} className="animate-spin" />
        ) : (
          <DownloadIcon size={13} />
        )}
        <span>{failed ? 'Retry' : 'Download'}</span>
      </button>
    </div>
  )
}

/**
 * Lightweight Markdown Parser and Renderer for code blocks, bold, lists, and links.
 */
/**
 * Split a reply into prose and fenced code.
 *
 * The info string is read as everything up to the newline rather than a
 * conservative `[a-zA-Z0-9_-]` set, because the languages people actually get
 * back include `c++`, `objective-c` and `shell` — each of which the old pattern
 * silently refused, dropping that block back to prose with its backticks showing.
 *
 * The closing fence is optional so a block that is still arriving renders as a
 * box from the moment it opens. Requiring it meant a streaming answer showed raw
 * backticks and code as plain text, then snapped the lot into a box at the end.
 */
const CODE_FENCE = /```([^\n`]*)\r?\n([\s\S]*?)(?:```|$)/g

function MarkdownRenderer({ content, isUser }: { content: string; isUser: boolean }): JSX.Element {
  const blocks = useMemo(() => {
    if (!content) return []

    const result: Array<{ type: 'code' | 'text'; lang?: string; text: string; open?: boolean }> = []
    let lastIndex = 0
    let match: RegExpExecArray | null

    CODE_FENCE.lastIndex = 0
    while ((match = CODE_FENCE.exec(content)) !== null) {
      // A zero-width match would spin this loop forever; the body group is lazy
      // so it can be empty, but the fence itself always consumes at least three
      // characters — this guards the case where it somehow does not.
      if (match[0].length === 0) break

      if (match.index > lastIndex) {
        result.push({ type: 'text', text: content.slice(lastIndex, match.index) })
      }
      result.push({
        type: 'code',
        lang: match[1] || 'text',
        text: match[2],
        open: !match[0].endsWith('```')
      })
      lastIndex = match.index + match[0].length
    }

    if (lastIndex < content.length) {
      result.push({ type: 'text', text: content.slice(lastIndex) })
    }

    return result
  }, [content])

  return (
    <div className="space-y-2">
      {blocks.map((block, idx) => {
        if (block.type === 'code') {
          return <CodeBlock key={idx} lang={block.lang} code={block.text} open={block.open} />
        }
        return <FormattedText key={idx} text={block.text} isUser={isUser} />
      })}
    </div>
  )
}

/**
 * One fenced block, in its own scrollable box with a copy action.
 *
 * `open` means the closing fence has not arrived yet — the model is still writing
 * this block. It only changes the header, which shows a pulsing dot so a box that
 * is filling in reads as "still arriving" rather than as a finished, oddly short
 * answer.
 */
function CodeBlock({
  lang,
  code,
  open
}: {
  lang?: string
  code: string
  open?: boolean
}): JSX.Element {
  const [copied, setCopied] = useState(false)

  const handleCopy = (): void => {
    void navigator.clipboard.writeText(code)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  return (
    <div className="my-2 overflow-hidden rounded-lg bg-surface-2 text-fg border border-line/60">
      <div className="flex items-center justify-between bg-surface-3 px-3 py-1 text-micro font-mono text-fg-subtle border-b border-line/40">
        <span className="flex items-center gap-1.5">
          <span>{lang || 'code'}</span>
          {open && (
            <span
              className="h-1.5 w-1.5 rounded-full bg-accent animate-pulse"
              title="Still writing…"
            />
          )}
        </span>
        <button
          type="button"
          onClick={handleCopy}
          className="flex items-center gap-1 text-fg-muted hover:text-fg transition-colors"
        >
          {copied ? (
            <>
              <CheckIcon size={12} className="text-emerald-500" />
              <span className="text-emerald-500">Copied</span>
            </>
          ) : (
            <>
              <CopyIcon size={12} />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>
      {/*
        `sp-scroll-x`, not `sp-scroll`: the latter pins overflow-x to hidden for
        the vertical panes it was written for, and on a code block that silently
        clipped every line longer than the bubble — with no scrollbar to reveal
        it, the tail of the code simply was not there.
      */}
      <pre className="sp-scroll-x p-3 font-mono text-[11.5px] leading-relaxed select-text">
        <code>{open ? code.replace(/\s+$/, '') : code.trim()}</code>
      </pre>
    </div>
  )
}

function FormattedText({ text, isUser }: { text: string; isUser: boolean }): JSX.Element {
  const lines = text.split('\n')

  return (
    <div className="space-y-1">
      {lines.map((line, lineIdx) => {
        const trimmed = line.trim()
        if (!trimmed) return <div key={lineIdx} className="h-1" />

        // Bullet point
        if (trimmed.startsWith('- ') || trimmed.startsWith('* ')) {
          return (
            <div key={lineIdx} className="flex items-start gap-1.5 pl-1">
              <span className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${isUser ? 'bg-white' : 'bg-accent'}`} />
              <span>{parseInline(trimmed.slice(2), isUser)}</span>
            </div>
          )
        }

        // Numbered list
        const numMatch = trimmed.match(/^(\d+)\.\s+(.*)/)
        if (numMatch) {
          return (
            <div key={lineIdx} className="flex items-start gap-1.5 pl-1">
              <span className="font-semibold text-fg-muted shrink-0 text-micro">{numMatch[1]}.</span>
              <span>{parseInline(numMatch[2], isUser)}</span>
            </div>
          )
        }

        return <p key={lineIdx}>{parseInline(line, isUser)}</p>
      })}
    </div>
  )
}

function parseInline(str: string, isUser: boolean): (string | JSX.Element)[] {
  // Parses inline code `...`, bold **...**, and italic *...*
  const parts: (string | JSX.Element)[] = []
  let key = 0

  const tokens = str.split(/(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*)/g)

  for (const token of tokens) {
    if (!token) continue
    if (token.startsWith('`') && token.endsWith('`')) {
      parts.push(
        <code
          key={key++}
          className={`rounded px-1 py-0.5 font-mono text-[11px] ${
            isUser ? 'bg-white/20 text-white' : 'bg-surface-2 text-accent border border-line/40'
          }`}
        >
          {token.slice(1, -1)}
        </code>
      )
    } else if (token.startsWith('**') && token.endsWith('**')) {
      parts.push(
        <strong key={key++} className="font-semibold">
          {token.slice(2, -2)}
        </strong>
      )
    } else if (token.startsWith('*') && token.endsWith('*')) {
      parts.push(
        <em key={key++} className="italic">
          {token.slice(1, -1)}
        </em>
      )
    } else {
      parts.push(token)
    }
  }

  return parts
}
