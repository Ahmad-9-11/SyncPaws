/**
 * AiBubble — High-fidelity message bubble component for the unified AI thread.
 *
 * Renders distinct Provider + Model badges (with provider color dots), markdown content,
 * syntax-highlighted code blocks with copy action, and timestamps.
 */
import { useState, useMemo, memo } from 'react'
import type { AiMessage } from '@shared/types'
import { formatTime } from '../../shared/format'
import { CopyIcon, CheckIcon } from '../../shared/icons'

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
 * Lightweight Markdown Parser and Renderer for code blocks, bold, lists, and links.
 */
function MarkdownRenderer({ content, isUser }: { content: string; isUser: boolean }): JSX.Element {
  const blocks = useMemo(() => {
    if (!content) return []

    // Split code blocks ```lang ... ```
    const codeBlockRegex = /```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g
    const result: Array<{ type: 'code' | 'text'; lang?: string; text: string }> = []
    let lastIndex = 0
    let match: RegExpExecArray | null

    while ((match = codeBlockRegex.exec(content)) !== null) {
      if (match.index > lastIndex) {
        result.push({ type: 'text', text: content.slice(lastIndex, match.index) })
      }
      result.push({ type: 'code', lang: match[1] || 'text', text: match[2] })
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
          return <CodeBlock key={idx} lang={block.lang} code={block.text} />
        }
        return <FormattedText key={idx} text={block.text} isUser={isUser} />
      })}
    </div>
  )
}

function CodeBlock({ lang, code }: { lang?: string; code: string }): JSX.Element {
  const [copied, setCopied] = useState(false)

  const handleCopy = (): void => {
    void navigator.clipboard.writeText(code)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  return (
    <div className="my-2 overflow-hidden rounded-lg bg-surface-2 text-fg border border-line/60">
      <div className="flex items-center justify-between bg-surface-3 px-3 py-1 text-micro font-mono text-fg-subtle border-b border-line/40">
        <span>{lang || 'code'}</span>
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
      <pre className="sp-scroll overflow-x-auto p-3 font-mono text-[11.5px] leading-relaxed select-text">
        <code>{code.trim()}</code>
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
