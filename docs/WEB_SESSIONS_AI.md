# SyncPaws — Multi-AI Web Session + Shared Memory Upgrade

You are working on **SyncPaws**, a desktop application that lets users interact with multiple AI providers from one unified interface.

The goal of this update is to completely redesign the AI integration layer so SyncPaws is **local-first, provider-agnostic, updateable, and capable of maintaining one shared conversation context across multiple AI providers.**

---

## 1. REMOVE THE CURRENT API-KEY-BASED AI ARCHITECTURE

SyncPaws currently uses provider API keys to communicate with AI models.

We want to move away from making SyncPaws depend on its own API integrations wherever possible.

Do NOT simply delete the existing AI system immediately.

First:

1. Inspect the existing AI architecture.
2. Identify every place where provider API keys are:

   * stored
   * requested
   * validated
   * sent to a backend
   * used to make model requests
   * exposed in frontend code
3. Identify every component that depends on the current API-based model system.
4. Refactor the architecture into a **provider adapter system** so the AI transport layer is replaceable.

The final architecture should allow SyncPaws to support local authenticated web sessions as a provider transport without tightly coupling the rest of the application to any specific provider.

---

# 2. LOCAL WEB-SESSION ARCHITECTURE

SyncPaws is a **desktop application**, not a centralized SaaS service.

Each user runs SyncPaws on their own computer.

Therefore:

* Do NOT create a centralized browser farm.
* Do NOT run one browser instance per user on a SyncPaws server.
* Do NOT send users' AI sessions to our servers.
* AI provider sessions should remain local to the user's machine.

Conceptually:

User's Computer

```text
SyncPaws Desktop
│
├── ChatGPT session
├── Claude session
├── Gemini session
├── Other provider sessions
│
└── Shared SyncPaws Memory
```

The user should be able to authenticate with providers through their own browser/session.

SyncPaws should never ask users to give SyncPaws their provider passwords.

Use secure local session storage and OS-level credential/keychain facilities where appropriate.

---

# 3. PROVIDER ADAPTER SYSTEM

Create a provider abstraction.

For example:

```text
AIProvider
├── ChatGPTProvider
├── ClaudeProvider
├── GeminiProvider
└── FutureProvider
```

Each provider adapter should expose a common interface such as:

```text
connect()
disconnect()
isConnected()
getSessionStatus()
sendMessage()
streamResponse()
createConversation()
loadConversation()
getCapabilities()
```

The rest of SyncPaws must NOT care whether the response came from ChatGPT, Claude, Gemini, or another provider.

Example:

```text
SyncPaws Conversation Engine
          ↓
      AIProvider
          ↓
 ┌────────┼─────────┐
 ↓        ↓         ↓
ChatGPT  Claude   Gemini
```

This abstraction is extremely important.

If one provider changes its web interface, only that provider adapter should need updating.

---

# 4. AUTOMATIC UPDATES FOR PROVIDER ADAPTERS

Design the application so provider integrations can be updated independently from the main SyncPaws application whenever practical.

We want to avoid:

```text
Provider changes website
        ↓
SyncPaws completely breaks
        ↓
Users must manually reinstall everything
```

Instead aim for:

```text
SyncPaws starts
      ↓
Check provider adapter versions
      ↓
Check for available compatible updates
      ↓
Update adapter if appropriate
      ↓
Start SyncPaws
```

Important:

* Never silently download arbitrary executable code.
* Updates must be authenticated/verified.
* Use signed releases or another secure integrity mechanism.
* Maintain version compatibility.
* Have rollback capability if an update fails.
* Do not make the application dependent on a live internet connection for basic UI functionality.
* If an update is unavailable, continue using the last known compatible adapter.

Build this as a proper **Provider Integration/Plugin Version Manager** rather than hardcoding update URLs throughout the application.

---

# 5. SHARED SYNPCAWS MEMORY

This is one of the most important features.

ChatGPT, Claude, Gemini, etc. should NOT have separate isolated SyncPaws memories.

SyncPaws itself owns the shared conversation state.

Conceptually:

```text
                 SYNC PAWS MEMORY
                       │
          ┌────────────┼────────────┐
          ↓            ↓            ↓
       ChatGPT       Claude       Gemini
```

When the user switches models, the new provider receives the relevant SyncPaws context.

---

# 6. MEMORY STRUCTURE

Do NOT simply store one gigantic conversation transcript forever.

Create structured memory.

For example:

```text
Conversation
├── id
├── title
├── createdAt
├── updatedAt
├── messages[]
├── activeProvider
├── participants[]
│
├── memory
│   ├── userFacts[]
│   ├── projectContext[]
│   ├── importantDecisions[]
│   ├── preferences[]
│   ├── goals[]
│   ├── unresolvedTasks[]
│   └── summaries[]
│
└── providerSessions[]
```

Store:

### Recent Context

The most recent messages that are likely to matter.

### Long-Term Memory

Important information that should survive across conversations.

### Conversation Summary

A compressed representation of older conversation history.

### Important Decisions

Things the user and AI explicitly decided.

### Current Task

What the user is currently trying to accomplish.

### User Preferences

Preferences relevant to future AI interactions.

### Project Context

Files, technologies, architecture decisions, requirements, etc.

---

# 7. MODEL SWITCHING

Add a first-class **Switch AI** capability.

Example:

```text
User is talking to ChatGPT
          ↓
ChatGPT reaches its limit / user wants another model
          ↓
User clicks "Continue with Claude"
          ↓
SyncPaws prepares context
          ↓
Claude receives relevant context
          ↓
Claude continues the conversation
```

The conversation must remain the same SyncPaws conversation.

Do NOT create a completely separate conversation just because the provider changed.

Example:

```text
Conversation #42

Messages:
1. User
2. ChatGPT
3. User
4. ChatGPT
5. User
6. Claude
7. User
8. Claude
9. Gemini
10. User
11. Gemini
```

Each message should record which provider/model generated it.

Example:

```json
{
  "role": "assistant",
  "provider": "claude",
  "model": "current",
  "content": "..."
}
```

---

# 8. CONTEXT HANDOFF

When switching providers, build a Context Package.

Example:

```text
SYNC PAWS CONTEXT

Conversation:
Building SyncPaws

Current Objective:
Design the multi-provider AI architecture.

Important Decisions:
- SyncPaws is a desktop application.
- AI sessions remain local.
- Multiple providers can be used.
- SyncPaws maintains shared memory.
- Users can switch providers during a conversation.

Recent Conversation:
...

Long-Term Memory:
...

Current Task:
...

Unresolved Questions:
...
```

The provider adapter should then convert this into whatever input format is appropriate for that provider.

Do NOT make the core memory format provider-specific.

---

# 9. MULTIPLE CHATS

Users must be able to have many independent conversations.

Example:

```text
Chats

├── SyncPaws Development
├── University Project
├── Learning DSA
├── Portfolio
├── Random Questions
└── Anime Discussion
```

Each conversation has its own:

* messages
* memory
* summaries
* context
* provider history
* active provider

Switching providers in one conversation must NOT affect another conversation.

---

# 10. MULTIPLE PROVIDERS IN THE SAME CHAT

Allow the user to switch providers at any point.

Example:

```text
SyncPaws Development

ChatGPT
   ↓
Claude
   ↓
Gemini
   ↓
ChatGPT
   ↓
Claude
```

All of them should understand the same SyncPaws conversation state.

---

# 11. "ASK MULTIPLE AIs"

Design the architecture so a future feature can allow:

```text
User:
"How should I structure this database?"

        ↓

┌────────────┬────────────┬────────────┐
│  ChatGPT   │   Claude   │   Gemini   │
└────────────┴────────────┴────────────┘
        ↓
   Three responses
        ↓
 SyncPaws comparison
```

Do not necessarily implement the complete feature now unless the existing application architecture makes it easy.

But the provider abstraction MUST support it later.

---

# 12. LOCAL-FIRST PRIVACY

SyncPaws should be designed around:

> **Your accounts. Your sessions. Your conversations. Your memory.**

Avoid sending conversation data to a SyncPaws-owned server unless explicitly required by a future feature.

Prefer:

```text
User PC
│
├── AI sessions
├── conversations
├── memory
├── settings
└── provider configuration
```

rather than:

```text
User
 ↓
SyncPaws server
 ↓
AI providers
```

---

# 13. SECURE SESSION STORAGE

Provider authentication/session data is sensitive.

Never:

* store passwords in plaintext
* log session cookies
* print authentication tokens to console
* expose session data to the renderer unnecessarily
* put sensitive credentials in frontend source code
* commit credentials to Git

Use the operating system's secure credential storage where possible.

Follow the security model appropriate for the desktop framework being used.

Separate:

```text
Renderer
    ↓
Secure IPC
    ↓
Main process
    ↓
Secure session storage
```

Do not expose Node/system APIs directly to an untrusted renderer.

---

# 14. PROVIDER CAPABILITIES

Not every AI provider will behave identically.

Create a capability system:

```text
ProviderCapabilities

supportsStreaming
supportsFileUpload
supportsImages
supportsLongContext
supportsConversationHistory
supportsAttachments
supportsModelSelection
supportsRegeneration
supportsStopGeneration
```

The UI should adapt based on provider capabilities.

For example:

```text
Claude
[✓ Streaming]
[✓ Attachments]
[✓ Images]

Provider X
[✓ Streaming]
[✗ Attachments]
```

---

# 15. SESSION MANAGEMENT UI

Create a clean provider/session manager.

Example:

```text
AI CONNECTIONS

● ChatGPT
  Connected
  Session active

● Claude
  Connected
  Session active

○ Gemini
  Not connected

[ Connect ]
```

The user should be able to:

* connect
* disconnect
* reconnect
* check session status
* remove local session data
* see whether an integration is outdated
* update an integration

Never display sensitive cookies/tokens.

---

# 16. SESSION FAILURE HANDLING

If a provider session expires:

```text
Claude session expired.

[Reconnect Claude]
```

Do not lose the conversation.

The SyncPaws conversation remains intact.

The user can reconnect and continue.

If a provider becomes temporarily unavailable:

```text
Claude is currently unavailable.

[Continue with ChatGPT]
[Continue with Gemini]
```

The user should always retain access to their SyncPaws conversation history.

---

# 17. PROVIDER UI CHANGES

Provider web interfaces may change.

Keep all provider-specific logic isolated.

For example:

```text
/providers
    /chatgpt
        adapter
        session
        parser
        capabilities
        version
    /claude
        adapter
        session
        parser
        capabilities
        version
    /gemini
        adapter
        session
        parser
        capabilities
        version
```

Do NOT scatter provider-specific selectors, URLs, parsing logic, or assumptions throughout the application.

---

# 18. NO ASSUMPTION OF UNLIMITED USAGE

The application must NOT assume that web sessions provide unlimited AI usage.

Each provider can have its own:

* usage limits
* subscription requirements
* rate limits
* authentication requirements
* anti-automation systems
* regional restrictions
* feature restrictions

SyncPaws should detect failures and present them clearly instead of attempting to bypass provider restrictions.

Do not implement CAPTCHA bypasses, rate-limit bypasses, authentication bypasses, or similar mechanisms.

---

# 19. ERROR HANDLING

Create normalized errors:

```text
ProviderError
├── SESSION_EXPIRED
├── NOT_AUTHENTICATED
├── RATE_LIMITED
├── PROVIDER_UNAVAILABLE
├── NETWORK_ERROR
├── PROVIDER_CHANGED
├── UNSUPPORTED_FEATURE
└── UNKNOWN_ERROR
```

The UI should translate these into understandable messages.

Example:

```text
Claude session expired.

Your conversation is safe.

Reconnect Claude or continue with another AI.
```

---

# 20. OFFLINE BEHAVIOR

SyncPaws should still allow users to:

* view conversations
* search conversations
* view memory
* edit/delete conversations
* manage local settings

when AI providers are unavailable.

The application should not crash because a provider session cannot be loaded.

---

# 21. MIGRATION FROM CURRENT API SYSTEM

This is extremely important.

Existing SyncPaws users may already have:

* API keys
* conversations
* provider settings
* model preferences

Create a migration path.

Do NOT blindly delete existing data.

Before changing the architecture:

1. Identify current storage.
2. Preserve existing conversations.
3. Remove obsolete API-key UI only after migration logic is implemented.
4. Clearly explain what happens to existing API keys.
5. Allow the user to remove obsolete credentials securely.
6. Keep the conversation data compatible with the new shared-memory system.

If API providers are still useful as an optional fallback, design the architecture so API transport can remain as an optional provider adapter rather than being tightly coupled to SyncPaws.

---

# 22. IMPORTANT PRODUCT PRINCIPLE

SyncPaws should treat the AI provider as **replaceable**.

The user should feel like they are talking to:

> **SyncPaws**

rather than separately talking to:

> ChatGPT
> Claude
> Gemini

The provider is simply the intelligence engine currently powering the conversation.

The persistent identity belongs to the SyncPaws conversation.

---

# 23. UX

The user should be able to see which AI is currently active.

Example:

```text
┌─────────────────────────────────────────────┐
│ SyncPaws Development             ● Claude   │
├─────────────────────────────────────────────┤
│                                             │
│ You:                                        │
│ How should we structure the memory system?  │
│                                             │
│ Claude:                                     │
│ ...                                         │
│                                             │
├─────────────────────────────────────────────┤
│ [ ChatGPT ▼ ]                               │
│                                             │
│ Message...                         [Send]   │
└─────────────────────────────────────────────┘
```

Provider switching should be extremely easy.

Potential interaction:

```text
[ Claude ▼ ]

ChatGPT
Claude ✓
Gemini

──────────────

Continue with...
```

When switching, show:

```text
Preparing context for Claude...
```

Then continue.

---

# 24. MEMORY CONTROLS

Give users control over their memory.

Add:

```text
Memory

[View Memory]

User Facts
Project Context
Important Decisions
Preferences
Conversation Summaries

[Clear Conversation Memory]
[Clear All SyncPaws Memory]
```

The user should be able to inspect what SyncPaws remembers.

Do not create an opaque memory system where the user has no idea what information is being retained.

---

# 25. DO NOT OVERENGINEER THE FIRST VERSION

Keep the implementation practical.

First achieve:

1. Local provider sessions
2. ChatGPT integration
3. Claude integration
4. Gemini integration
5. Shared conversation storage
6. Provider switching
7. Context handoff
8. Multiple conversations
9. Secure local session storage
10. Provider adapter architecture
11. Safe integration update mechanism

Do not immediately build:

* complex autonomous agents
* vector databases
* huge distributed systems
* cloud infrastructure
* unnecessary microservices
* complicated AI orchestration

SyncPaws is a desktop application.

Keep it simple.

---

# 26. FINAL TARGET ARCHITECTURE

The desired architecture should conceptually become:

```text
                         SYNCPAWS
                            │
              ┌─────────────┴─────────────┐
              │                           │
        Conversation Engine         Provider Manager
              │                           │
        Shared Memory                ┌─────┼─────┐
              │                      │     │     │
        Context Builder           GPT   Claude Gemini
              │                      │     │     │
              └──────────────────────┼─────┼─────┘
                                     │
                              Local User Sessions
```

And the most important flow:

```text
User
 ↓
SyncPaws conversation
 ↓
ChatGPT
 ↓
SyncPaws stores response
 ↓
Memory/context updated
 ↓
User switches to Claude
 ↓
SyncPaws builds context
 ↓
Claude continues
 ↓
SyncPaws updates memory
 ↓
User switches to Gemini
 ↓
Gemini continues
```

The user should experience this as **one continuous conversation**, even though different AI providers power different parts of it.

---

## YOUR TASK

Before changing code:

1. Inspect the entire existing SyncPaws codebase.
2. Identify the current AI/API-key architecture.
3. Identify the desktop framework and current process architecture.
4. Identify current conversation/message storage.
5. Identify existing authentication/session handling.
6. Produce a short architecture assessment.
7. Then implement the new provider abstraction and shared-memory architecture incrementally.

**Do not rewrite the entire project from scratch.**

Preserve existing functionality wherever possible.

Make the smallest architectural changes necessary to achieve the new design.

After implementation, test:

* starting SyncPaws
* connecting each provider
* reconnecting an expired session
* creating multiple chats
* sending messages
* switching ChatGPT → Claude
* switching Claude → Gemini
* switching Gemini → ChatGPT
* preserving conversation history
* preserving shared memory
* restarting SyncPaws
* verifying local session persistence
* handling provider failure
* handling provider integration updates
* removing/disconnecting a provider
* ensuring sensitive session data never appears in logs or renderer code

The final result should feel like:

> **One AI workspace. Multiple AI providers. One shared memory. One continuous conversation.**
