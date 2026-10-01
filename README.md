# SyncPaws

A desktop **tray app that unifies contact search and screenshot‑sending across
your logged‑in messaging platforms** — WhatsApp, Instagram, Telegram (with
Discord and Slack scaffolded). Copy an image, hit a global shortcut, type a
name, and fire it off to the right person on the right platform — without
hunting through five separate web apps. A small animated cat mascot watches your
cursor from the corner while you work.

> **Privacy by design.** SyncPaws never stores message content and never talks
> to any network itself. It only *drives your own already‑logged‑in web
> sessions* inside isolated, per‑platform views. The local history log records
> only *that* you sent something (contact, platform, timestamp) — never what.

---

## Contents

- [Requirements](#requirements)
- [Quick start](#quick-start)
- [How it works](#how-it-works)
- [Project layout](#project-layout)
- [Configuration (`SYNCPAWS_*`)](#configuration-syncpaws_)
- [Adding a new platform adapter](#adding-a-new-platform-adapter)
- [Icons &amp; assets](#icons--assets)
- [Building &amp; packaging](#building--packaging)
- [Testing, linting, type‑checking](#testing-linting-type-checking)
- [License](#license)

---

## Requirements

- **Node.js ≥ 18**
- **npm** (ships with Node)
- Windows or macOS for packaging (Linux runs in dev; `app.png` is the Linux icon
  source). Native tooling (`sharp`) is **dev‑only** — nothing native ships at
  runtime.

## Quick start

```bash
npm install        # install dependencies
npm run dev        # launch the app with hot reload (electron-vite)
```

`npm run dev` starts the Electron main process plus the three renderer apps on a
shared Vite dev server. SyncPaws is a **tray app** — it has no dock icon on
macOS and does not quit when windows close; find it in the menu bar / system
tray. Press the global shortcut (**`Ctrl/Cmd + Shift + K`** by default) to open
the search popup.

First run: each platform opens its web app inside a hidden, isolated view. Log
in once per platform (the session persists), and from then on search and send
work against your live sessions.

## How it works

SyncPaws is an **Electron + TypeScript + React** app with three process layers,
wired through a single typed IPC surface:

- **Main** (`src/main`) — the composition root. `AppController` owns config,
  theme, the tray, the three windows, the hidden platform views, and the
  background services (clipboard watcher, mascot cursor tracker, send history).
  `index.ts` stays a thin bootstrap; the IPC handlers stay declarative.
- **Preload** (`src/preload`) — one narrow, `contextBridge`‑exposed API per
  window. No `nodeIntegration`; renderers get only a typed, minimal surface.
- **Renderer** (`src/renderer`) — three independent React apps (popup, settings,
  mascot), sharing shared UI helpers and the shared domain types.

Two design choices carry most of the weight:

1. **The platform adapter pattern.** Every messaging platform is a
   `PlatformAdapter` (`src/main/platforms`). Core logic — search, ranking,
   sending, the UI — iterates the adapter *registry* and never hard‑codes a
   platform. Adding one is a self‑contained change (see below). Each adapter
   drives its platform's own web UI via injected, selector‑based scripts, so a
   platform UI change is a **one‑file** fix, and a broken selector *degrades*
   that one platform to a "reconnect" hint instead of throwing into the popup.
2. **Isolated sessions.** Each platform loads in its own Electron
   `session.partition` (`persist:<id>`), so logins never bleed across platforms
   and clearing one leaves the others untouched.

Cross‑platform **search ranking** and **contact merging** live in
`src/shared/ranking.ts` (with `fuzzy.ts` and `nicknames.ts`) — pure, framework‑
free, and unit‑tested. That's what lets "mike" find *Michael*, and folds the
same person's WhatsApp and Telegram chats into one contact.

## Project layout

```
src/
  main/                 Electron main process
    app-controller.ts   composition root + all orchestration
    index.ts            thin bootstrap (single-instance, ready → controller)
    env.ts              SYNCPAWS_* env override helpers
    logger.ts           levelled logger (SYNCPAWS_LOG_LEVEL)
    ipc/handlers.ts     typed IPC endpoints → controller methods
    platforms/          the adapter pattern
      base-platform.ts    contract + BasePlatformAdapter (shared orchestration)
      stub-platform.ts    StubPlatformAdapter (deferred platforms)
      registry.ts         the ONE place platforms are registered
      whatsapp.ts …       one file per platform
    services/           clipboard watcher, mascot cursor, startup, theme, history
    views/view-host.ts  hosts the hidden per-platform WebContentsViews
    windows/            popup / settings / mascot windows + renderer-url loader
    tray.ts             system tray glyph + menu
  preload/              one typed contextBridge API per window
  renderer/
    popup/              the search + send popup (React)
    settings/           the settings window (React)
    mascot/             the animated cat (inline SVG, cursor-tracking)
    shared/             shared renderer UI (avatar, theme, platform labels)
  shared/               framework-free domain code (imported everywhere)
    types.ts            the shared vocabulary (PlatformId, SearchResult, …)
    defaults.ts         PLATFORM_META + default config
    ranking.ts          search ranking + cross-platform contact merge
    fuzzy.ts            normalisation + fuzzy match scoring
    nicknames.ts        nickname ⇄ canonical-name folding
    ipc-channels.ts     typed IPC channel + event definitions
scripts/                asset generation (icons, mascot preview) — run via tsx
tests/                  Vitest unit tests for the shared logic
resources/tray/         generated runtime tray glyphs
assets/icons/           generated packaging icons
```

Path aliases (`@shared`, `@main`, `@renderer`) mirror the tsconfig `paths` and
the `electron.vite.config.ts` aliases, so imports read identically in the
editor, at type‑check time, and at bundle time.

## Configuration (`SYNCPAWS_*`)

All configuration is optional; sane defaults apply. Runtime overrides are read
directly from `process.env`, so set them **in your shell before launching**:

```powershell
# PowerShell (Windows)
$env:SYNCPAWS_DEVTOOLS = 'true'; npm run dev
```

```bash
# bash / zsh (macOS, Linux)
SYNCPAWS_DEVTOOLS=true npm run dev
```

A `.env` file (git‑ignored) is a convenient place to keep them — copy
`.env.example` to `.env` — provided your shell or launcher exports it into the
environment. See `.env.example` for the annotated list.

| Variable                 | Values / default                          | Effect |
| ------------------------ | ----------------------------------------- | ------ |
| `SYNCPAWS_DEVTOOLS`      | `true` \| `false` — default `false`       | Auto‑open each renderer's DevTools (detached) on load. **Dev builds only.** |
| `SYNCPAWS_LOG_LEVEL`     | `error` \| `warn` \| `info` \| `debug` — default `info` | Main‑process log verbosity. |
| `SYNCPAWS_SHORTCUT`      | Electron accelerator — default `CommandOrControl+Shift+K` | Override the global show/hide shortcut. When set, it **wins over** the in‑app setting (changing the shortcut in Settings has no effect while this is set). |
| `SYNCPAWS_EAGER_SESSIONS`| `true` \| `false` — default `false`       | Pre‑warm the hidden platform views on launch instead of lazily on first search. Lazy (the default) is lighter on idle RAM; adapters initialise on demand either way. |

## Adding a new platform adapter

The whole architecture exists to make this cheap. Because the registry and
config are keyed by `Record<PlatformId, …>`, **TypeScript's exhaustiveness
checking leads you by the hand** — `npm run typecheck` will error until every
required spot is filled in. Steps, in order:

### 1. Declare the id — `src/shared/types.ts`

Add it to both the union and the ordered list:

```ts
export type PlatformId = 'instagram' | 'whatsapp' | 'telegram' | 'discord' | 'slack' | 'signal'

export const PLATFORM_IDS: readonly PlatformId[] = [
  'whatsapp', 'instagram', 'telegram', 'discord', 'slack', 'signal'
] as const
```

### 2. Describe it — `src/shared/defaults.ts`

Add a `PLATFORM_META` entry (the single source of truth for brand colour, web
URL, and session partition), plus a default in `createDefaultConfig().platforms`
(the compiler requires both):

```ts
signal: {
  id: 'signal',
  displayName: 'Signal',
  webUrl: 'https://your-signal-web-url/',
  color: '#3A76F0',
  sessionPartition: 'persist:signal',   // isolated login — always persist:<id>
  maturity: 'full'                       // or 'stub' while deferred
},
```

```ts
// in createDefaultConfig().platforms — enabled defaults to (maturity === 'full')
signal: { enabled: true },
```

### 3. Implement the adapter — `src/main/platforms/signal.ts`

**Full adapter** — subclass `BasePlatformAdapter` and implement the five
abstract methods. The base class already handles readiness guards, timeouts,
error containment, status reporting, and the reference "paste image and send"
flow; you supply only platform‑specific selectors and script bodies:

```ts
import type { SearchResult } from '@shared/types'
import { PLATFORM_META } from '@shared/defaults'
import { BasePlatformAdapter } from './base-platform'

export class SignalAdapter extends BasePlatformAdapter {
  constructor() {
    super(PLATFORM_META.signal)
  }

  async isLoggedIn(): Promise<boolean> {
    return this.run(`return !!$('[data-logged-in-marker]');`, { fallback: false })
  }

  async search(query: string): Promise<SearchResult[]> {
    // Use this.run(...) to scrape; this.buildResult(...) to normalise each row.
    return this.run(`/* … */ return [];`, { fallback: [], label: 'signal: search' })
  }

  async getRecentChats(limit: number): Promise<SearchResult[]> { /* … */ return [] }
  async openChat(chatId: string): Promise<void> { /* reveal + navigate */ }
  async sendClipboardContent(chatId: string): Promise<void> {
    await this.openChat(chatId)
    await this.pasteImageAndSend({ focusComposer: `/* focus + return true */`, /* sendSelector? */ })
  }
}
```

Injected scripts run in the page's own isolated world with a shared **prelude**
of helpers already in scope: `$`, `$$`, `pick`/`pickAll` (try selectors in turn
for resilience to UI churn), `waitFor`, `text`, `visible`, `sleep`, and
`typeInto` (handles `<input>`, `<textarea>`, and `contenteditable`). Use
`this.run(body, { fallback, label })` so a failing selector degrades the
platform gracefully rather than throwing, and `this.buildResult(...)` to turn a
scraped row into a full `SearchResult`. **`whatsapp.ts` is the reference
implementation** — copy its shape.

**Stub adapter** — if the strategy isn't ready, subclass `StubPlatformAdapter`
instead (see `discord.ts` / `slack.ts`). It implements the full contract with
honest no‑ops and shows a "coming soon" hint, so the platform slots into the
registry, IPC, and UI exactly like a real one. Set `maturity: 'stub'` in step 2;
finishing it later is just overriding `search`, `getRecentChats`, and
`sendClipboardContent`. (For Discord and Slack the recommended path is each
platform's **official API**, not scraping their obfuscated, virtualised DOM.)

### 4. Register it — `src/main/platforms/registry.ts`

One line in `REGISTRY` (the compiler requires it):

```ts
const REGISTRY: Record<PlatformId, AdapterFactory> = {
  whatsapp: () => new WhatsAppAdapter(),
  // …
  signal: () => new SignalAdapter(),
}
```

That's it — search, ranking, settings, the tray, and the popup pick the new
platform up automatically. Run `npm run typecheck` to confirm nothing was
missed, then `npm run dev`.

## Icons &amp; assets

Every binary icon is **rasterised from a single vector source**
(`scripts/lib/cat-art.ts`) so each size is crisp rather than resampled. Never
hand‑edit the PNGs — edit the art and regenerate:

```bash
npm run assets:icons     # regenerate all icons (tray + packaging)
npm run assets:mascot    # regenerate assets/mascot-preview.png (dev aid, not shipped)
```

The packaging scripts (`package`, `package:win`, `package:mac`, `build:unpack`)
run `assets:icons` **automatically**, so you rarely call it by hand.

### Naming convention

**`resources/tray/`** — runtime tray glyphs, resolved at runtime via
`process.resourcesPath` (see `src/main/paths.ts`) and copied next to the packaged
app by electron‑builder's `extraResources`. Twelve files: six variants × two
DPIs. Base size **16 px**, retina companion **`@2x`** = **32 px** (Electron auto‑
selects the right one):

| File (+ `@2x`)          | Platform         | State                              |
| ----------------------- | ---------------- | ---------------------------------- |
| `trayTemplate`          | macOS (template) | idle — OS tints it for light/dark  |
| `trayArmedTemplate`     | macOS (template) | armed (a clipboard image is ready) |
| `tray-light`            | Windows / Linux  | idle, light tray                   |
| `tray-light-armed`      | Windows / Linux  | armed, light tray (accent badge)   |
| `tray-dark`             | Windows / Linux  | idle, dark tray                    |
| `tray-dark-armed`       | Windows / Linux  | armed, dark tray (accent badge)    |

Pattern: **`tray[-<theme>][-armed][@2x].png`**. macOS uses the `…Template`
suffix, which Electron treats as a template image (pure black, auto‑inverted for
the menu bar). "Armed" = the clipboard watcher has an image staged to send.

**`assets/icons/`** — packaging icons referenced by `electron-builder.yml`:

| File       | Purpose                | Sizes                          |
| ---------- | ---------------------- | ------------------------------ |
| `app.png`  | source / Linux icon    | 1024 px                        |
| `app.ico`  | Windows (`win.icon`)   | 16, 24, 32, 48, 64, 128, 256   |
| `app.icns` | macOS (`mac.icon`)     | standard ICNS slots            |

## Building &amp; packaging

```bash
npm run build         # type-check, then bundle main + preload + renderer → out/
npm run start         # preview a production build locally (electron-vite preview)

npm run package       # icons → build → installer for the current OS      → dist/
npm run package:win   # icons → build → Windows NSIS installer (x64)       → dist/
npm run package:mac   # icons → build → macOS DMG (arm64 + x64)            → dist/
npm run build:unpack  # icons → build → unpacked app dir (no installer)    → dist/
```

Output lands in `dist/`. Windows produces a configurable **NSIS** installer;
macOS produces a **DMG** for both Apple Silicon and Intel. Build settings live in
`electron-builder.yml`.

## Testing, linting, type‑checking

```bash
npm test              # run the Vitest unit suite once
npm run test:watch    # watch mode
npm run typecheck     # tsc for the node (main/preload) and web (renderer) projects
npm run lint          # ESLint (--cache); lint:fix to autofix
npm run format        # Prettier write; format:check to verify
```

The unit tests cover the **framework‑free shared logic** — fuzzy matching,
nickname folding, search ranking / contact merging, and the default config /
platform metadata invariants — the parts where correctness matters and no
Electron runtime is needed. Anything touching Electron is kept out of the shared
layer specifically so it stays testable.

## License

MIT © SyncPaws
