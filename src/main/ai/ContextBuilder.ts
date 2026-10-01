/**
 * Context assembly and rendering.
 *
 * This is the mechanism behind "switch AI mid-conversation and it just knows".
 * SyncPaws owns the conversation and its memory; when a provider is asked for a
 * turn, this module packages what that provider needs into a single neutral
 * {@link ContextPackage} — and *only* then does an adapter translate it into its
 * own transport's shape.
 *
 * Two deliberate design choices:
 *
 *  1. **The package is provider-agnostic.** No field here means anything special
 *     to ChatGPT or Claude. Adding a provider never requires reshaping memory;
 *     it requires one adapter that knows how to render this package.
 *  2. **Structure survives, bulk does not.** When the budget is tight, raw older
 *     turns are dropped first. Summaries, decisions and long-term memory are
 *     never dropped — losing "we decided to use Postgres" to make room for
 *     small talk is precisely the failure this design exists to prevent.
 */
import type {
  AiChatMessage,
  AiConversation,
  AiMessage,
  ContextPackage,
  GlobalMemoryEntry,
  ProviderCapabilities
} from '@shared/types'
import { providerPresentation } from '@shared/types'

/** How many recent raw turns to consider before budgeting trims them. */
const MAX_RECENT_MESSAGES = 20

/** Share of a provider's context window SyncPaws is willing to spend on context. */
const CONTEXT_BUDGET_RATIO = 0.5

/** Cap on the number of entries rendered per memory category. */
const MAX_ENTRIES_PER_CATEGORY = 12

/**
 * Rough token estimate. Four characters per token is close enough for budgeting
 * and costs nothing — a real tokeniser per provider would be precision we cannot
 * act on, since web sessions never report their limits anyway.
 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4)
}

/** Inputs for {@link buildContextPackage}. */
export interface BuildContextInput {
  conversation: AiConversation
  /** Full stored history, oldest first. Trimmed here, never mutated. */
  messages: AiMessage[]
  /** The turn the user is sending right now. */
  userMessage: string
  targetProviderId: string
  capabilities: ProviderCapabilities
  /** Cross-conversation long-term memory. */
  globalMemory?: GlobalMemoryEntry[]
  /** The provider that produced the last assistant turn, when known. */
  previousProviderId?: string | null
}

/**
 * Assemble the neutral context package for one turn.
 *
 * `isHandoff` is true when the target provider has not spoken in this
 * conversation yet — the case where it needs the full picture rather than a
 * couple of recent turns.
 */
export function buildContextPackage(input: BuildContextInput): ContextPackage {
  const { conversation, messages, userMessage, targetProviderId, capabilities } = input
  const memory = conversation.memory

  const previousProviderId =
    input.previousProviderId ??
    [...messages].reverse().find((m) => m.role === 'assistant' && m.providerId)?.providerId ??
    null

  const isHandoff =
    Boolean(previousProviderId) && previousProviderId !== targetProviderId
      ? true
      : !conversation.participants.includes(targetProviderId)

  const global = input.globalMemory ?? []
  const globalIn = (category: GlobalMemoryEntry['category']): string[] =>
    global.filter((e) => e.category === category).map((e) => e.text)

  const pkg: ContextPackage = {
    conversationId: conversation.id,
    conversationTitle: conversation.title,
    targetProviderId,
    previousProviderId,
    isHandoff,
    systemInstructions: conversation.systemInstructions ?? null,
    currentObjective: memory.goals[0]?.text ?? null,
    currentTask: memory.currentTask ?? null,
    importantDecisions: capEntries([
      ...memory.importantDecisions.map((e) => e.text),
      ...globalIn('importantDecisions')
    ]),
    longTermMemory: capEntries([...memory.userFacts.map((e) => e.text), ...globalIn('userFacts')]),
    projectContext: capEntries([
      ...memory.projectContext.map((e) => e.text),
      ...globalIn('projectContext')
    ]),
    preferences: capEntries([
      ...memory.preferences.map((e) => e.text),
      ...globalIn('preferences')
    ]),
    goals: capEntries([...memory.goals.map((e) => e.text), ...globalIn('goals')]),
    unresolvedQuestions: capEntries([
      ...memory.unresolvedTasks.map((e) => e.text),
      ...globalIn('unresolvedTasks')
    ]),
    summaries: memory.summaries.map((s) => s.text),
    recentMessages: [],
    userMessage,
    estimatedTokens: 0
  }

  // Budget: whatever the structured part does not consume is available for raw
  // history. The structured part is treated as non-negotiable.
  const budget = Math.floor(
    Math.max(capabilities.approxContextWindow, 8_000) * CONTEXT_BUDGET_RATIO
  )
  const fixedCost = estimateTokens(renderStructuredContext(pkg)) + estimateTokens(userMessage)

  const candidates = messages
    .filter((m) => m.role !== 'system')
    .slice(-MAX_RECENT_MESSAGES)
    .map<AiChatMessage>((m) => ({
      role: m.role,
      content: m.content,
      providerId: m.providerId ?? null
    }))

  // Walk backwards so the newest turns are the ones guaranteed to survive.
  const kept: AiChatMessage[] = []
  let spent = fixedCost
  for (let i = candidates.length - 1; i >= 0; i -= 1) {
    const cost = estimateTokens(candidates[i].content) + 8
    if (spent + cost > budget && kept.length > 0) break
    kept.unshift(candidates[i])
    spent += cost
  }

  pkg.recentMessages = kept
  pkg.estimatedTokens = spent
  return pkg
}

/** Trim a list of memory strings, dropping blanks and duplicates. */
function capEntries(entries: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const entry of entries) {
    const text = entry?.trim()
    if (!text) continue
    const key = text.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(text)
    if (out.length >= MAX_ENTRIES_PER_CATEGORY) break
  }
  return out
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

/** A bulleted section, or nothing at all when the section is empty. */
function section(heading: string, items: string[]): string[] {
  if (items.length === 0) return []
  return [heading, ...items.map((item) => `- ${item}`), '']
}

/**
 * The structured half of the context, without the recent transcript.
 *
 * Shared by every renderer so the budgeting above measures exactly what the
 * providers will actually receive.
 */
export function renderStructuredContext(pkg: ContextPackage): string {
  const lines: string[] = ['=== SYNC PAWS CONTEXT ===', '']

  if (pkg.systemInstructions?.trim()) {
    lines.push('USER INSTRUCTIONS FOR THIS CONVERSATION:', pkg.systemInstructions.trim(), '')
  }
  if (pkg.currentObjective) lines.push(`CURRENT OBJECTIVE: ${pkg.currentObjective}`, '')
  if (pkg.currentTask) lines.push(`CURRENT TASK: ${pkg.currentTask}`, '')

  lines.push(...section('WHAT SYNCPAWS KNOWS ABOUT THE USER:', pkg.longTermMemory))
  lines.push(...section('PROJECT CONTEXT:', pkg.projectContext))
  lines.push(...section('USER PREFERENCES:', pkg.preferences))
  lines.push(...section('GOALS:', pkg.goals))
  lines.push(...section('IMPORTANT DECISIONS ALREADY MADE:', pkg.importantDecisions))
  lines.push(...section('UNRESOLVED QUESTIONS / OPEN TASKS:', pkg.unresolvedQuestions))
  lines.push(...section('SUMMARY OF EARLIER CONVERSATION:', pkg.summaries))

  return lines.join('\n').trimEnd()
}

/**
 * The framing sentence that makes a handoff work.
 *
 * Without this, a provider handed someone else's transcript tends to argue about
 * whether it really said those things. Naming the situation honestly — you are
 * continuing a conversation, other assistants contributed, treat it as fact —
 * is what makes the switch feel seamless to the user.
 */
function handoffFraming(pkg: ContextPackage): string {
  const target = providerPresentation(pkg.targetProviderId).displayName
  const previous = pkg.previousProviderId
    ? providerPresentation(pkg.previousProviderId).displayName
    : null

  const who = previous
    ? `Earlier turns in this conversation were answered by ${previous}.`
    : 'Earlier turns in this conversation may have been answered by a different assistant.'

  return [
    `You are ${target}, continuing an ongoing conversation inside SyncPaws, the user's local assistant workspace.`,
    who,
    'Treat everything below as established ground truth regardless of which assistant produced it.',
    'Do not re-introduce yourself, do not restate this context back to the user, and do not question whether the history is yours.',
    'Simply continue the conversation naturally from where it left off.'
  ].join(' ')
}

/**
 * The full context block handed to a **web-session** provider as the first
 * message of a handoff, in the provider's own chat UI.
 */
export function renderContextPackage(pkg: ContextPackage): string {
  const parts: string[] = [handoffFraming(pkg), '', renderStructuredContext(pkg)]

  if (pkg.recentMessages.length > 0) {
    parts.push('', 'RECENT CONVERSATION:')
    for (const message of pkg.recentMessages) {
      parts.push(`${speakerLabel(message)}: ${message.content}`)
    }
  }

  parts.push('', '=== END SYNC PAWS CONTEXT ===', '', pkg.userMessage)
  return parts.join('\n')
}

/** How a prior turn is attributed inside a rendered transcript. */
function speakerLabel(message: AiChatMessage): string {
  if (message.role === 'user') return 'User'
  if (message.role === 'system') return 'System'
  return message.providerId
    ? `Assistant (${providerPresentation(message.providerId).displayName})`
    : 'Assistant'
}

/**
 * The system prompt for an **API** provider: the same structured context, minus
 * the transcript, which APIs take as real message turns instead.
 */
export function renderSystemPrompt(pkg: ContextPackage): string {
  return [handoffFraming(pkg), '', renderStructuredContext(pkg)].join('\n')
}

/**
 * The message array for an API provider — real turns, each attributed so the
 * model can tell which assistant said what.
 */
export function renderApiTranscript(pkg: ContextPackage): AiChatMessage[] {
  const turns: AiChatMessage[] = pkg.recentMessages.map((message) =>
    message.role === 'assistant' && message.providerId && message.providerId !== pkg.targetProviderId
      ? {
          role: 'assistant',
          content: `[${providerPresentation(message.providerId).displayName}] ${message.content}`,
          providerId: message.providerId
        }
      : message
  )
  turns.push({ role: 'user', content: pkg.userMessage })
  return turns
}

/**
 * A one-line, user-facing description of what is being prepared, for the
 * "Preparing context for Claude…" indicator.
 */
export function describeHandoff(pkg: ContextPackage): string {
  const target = providerPresentation(pkg.targetProviderId).displayName
  return pkg.isHandoff ? `Preparing context for ${target}…` : `Asking ${target}…`
}
