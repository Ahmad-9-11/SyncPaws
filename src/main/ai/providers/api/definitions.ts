/**
 * Capability declarations for the optional API transports.
 *
 * REST APIs genuinely differ from web sessions: they expose model selection and
 * report usage, but they have no server-side conversation to resume. Declaring
 * that honestly is what lets one UI serve both kinds of provider without
 * pretending they are identical.
 */
import { BASE_CAPABILITIES, type ProviderCapabilities } from '@shared/types'

/** Shared shape: keys give model choice and streaming, but no vendor-side thread. */
const API_BASE: ProviderCapabilities = {
  ...BASE_CAPABILITIES,
  supportsStreaming: true,
  // SyncPaws replays its own stored history on every call, so history works —
  // it is just SyncPaws' history rather than the vendor's.
  supportsConversationHistory: true,
  supportsModelSelection: true,
  supportsRegeneration: true,
  supportsStopGeneration: true
}

export interface ApiProviderDefinition {
  capabilities: ProviderCapabilities
  /** Used when a conversation has no model recorded for this provider yet. */
  defaultModelId: string
  adapterVersion: string
}

export const API_PROVIDER_DEFINITIONS: Record<string, ApiProviderDefinition> = {
  openai: {
    capabilities: { ...API_BASE, supportsLongContext: true, approxContextWindow: 128_000 },
    defaultModelId: 'gpt-4o',
    adapterVersion: '1.0.0'
  },
  anthropic: {
    capabilities: { ...API_BASE, supportsLongContext: true, approxContextWindow: 200_000 },
    defaultModelId: 'claude-3-7-sonnet-latest',
    adapterVersion: '1.0.0'
  },
  google: {
    capabilities: { ...API_BASE, supportsLongContext: true, approxContextWindow: 1_048_576 },
    defaultModelId: 'gemini-2.0-flash',
    adapterVersion: '1.0.0'
  },
  openrouter: {
    capabilities: { ...API_BASE, supportsLongContext: true, approxContextWindow: 128_000 },
    defaultModelId: 'anthropic/claude-3.7-sonnet',
    adapterVersion: '1.0.0'
  }
}
