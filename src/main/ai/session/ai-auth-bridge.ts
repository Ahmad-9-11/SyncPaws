/**
 * AiAuthBridge — Local HTTP Server for Chrome Browser Authentication.
 *
 * Implements Antigravity-style external browser sign-in:
 *  1. Opens the user's default system browser (Google Chrome) via shell.openExternal.
 *  2. Serves a companion auth bridge page on http://127.0.0.1:<port>/auth?provider=<id>.
 *  3. Allows 1-click sync from Chrome to SyncPaws using a browser companion bookmarklet or token paste.
 *  4. Injects session cookies into Electron's persistent partition (persist:ai-<provider>)
 *     so the background session is instantly authenticated without opening any internal Electron windows.
 */
import http from 'node:http'
import { shell, session } from 'electron'
import type { Logger } from '@main/logger'
import { aiSessionPartition, providerPresentation } from '@shared/types'
import type { ConversationStore } from '../ConversationStore'

export interface AiAuthBridgeOptions {
  log: Logger
  store: ConversationStore
  onProviderConnected?: (providerId: string) => void
}

/**
 * The loopback ports the sign-in bridge may bind, in order of preference.
 *
 * Fixed rather than ephemeral because the companion Chrome extension is injected
 * into this page by URL match — a port it does not list is a port it never runs
 * on. Keep these in step with `content_scripts.matches` in
 * `extension/syncpaws-companion/manifest.json`.
 */
const AUTH_BRIDGE_PORTS = [49210, 49211, 49212] as const

export class AiAuthBridge {
  private server: http.Server | null = null
  private port = 49210
  private readonly log: Logger
  private readonly store: ConversationStore
  private readonly onProviderConnected?: (providerId: string) => void
  private connectedProviders = new Set<string>()

  constructor(options: AiAuthBridgeOptions) {
    this.log = options.log
    this.store = options.store
    this.onProviderConnected = options.onProviderConnected
  }

  /** Start local loopback HTTP server if not already running. */
  async start(): Promise<number> {
    if (this.server && this.server.listening) {
      return this.port
    }

    // The port is part of a contract with the companion extension, not an
    // implementation detail: its content script is injected by URL match, so it
    // only loads on the ports below. This used to fall back to a *random* free
    // port, which silently broke the one auth method that can actually read the
    // session — `chrome.cookies` sees `httpOnly` cookies, `document.cookie` (the
    // bookmarklet) never does, so a random port left users with a method that
    // imports a useless cookie set while claiming to have connected. Staying
    // inside a known set keeps the extension working; running out of ports is
    // reported rather than quietly downgraded.
    for (const candidate of AUTH_BRIDGE_PORTS) {
      const bound = await this.tryListen(candidate)
      if (bound) {
        this.port = candidate
        this.log.info(`[auth-bridge] listening on http://127.0.0.1:${this.port}`)
        return this.port
      }
    }

    throw new Error(
      `SyncPaws could not open its local sign-in port (tried ${AUTH_BRIDGE_PORTS.join(', ')}). ` +
        'Another SyncPaws window may already be running.'
    )
  }

  /**
   * Bind the loopback server to one port, resolving `false` when that port is
   * taken so the caller can move on to the next.
   */
  private tryListen(port: number): Promise<boolean> {
    return new Promise((resolve) => {
      const server = http.createServer((req, res) => {
        this.handleRequest(req, res).catch((err) => {
          this.log.error(`[auth-bridge] request error: ${String(err)}`)
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ ok: false, error: String(err) }))
        })
      })

      const onError = (err: NodeJS.ErrnoException): void => {
        server.removeListener('listening', onListening)
        if (err.code === 'EADDRINUSE') {
          this.log.info(`[auth-bridge] port ${port} is in use, trying the next one`)
        } else {
          this.log.error(`[auth-bridge] could not bind port ${port}: ${String(err)}`)
        }
        resolve(false)
      }
      const onListening = (): void => {
        server.removeListener('error', onError)
        this.server?.close()
        this.server = server
        resolve(true)
      }

      server.once('error', onError)
      server.once('listening', onListening)
      server.listen(port, '127.0.0.1')
    })
  }

  /** Get the auth URL for Chrome. */
  getAuthUrl(providerId: string): string {
    return `http://127.0.0.1:${this.port}/auth?provider=${encodeURIComponent(providerId)}`
  }

  /** Open the sign-in flow in the user's default browser (Google Chrome). */
  async openInChrome(providerId: string): Promise<void> {
    await this.start()
    const url = this.getAuthUrl(providerId)
    this.log.info(`[auth-bridge] opening sign-in in system browser: ${url}`)
    await shell.openExternal(url)
  }

  /** Stop the server on app shutdown. */
  dispose(): void {
    if (this.server) {
      this.server.close()
      this.server = null
    }
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    // CORS headers for local loopback requests from Chrome
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization')

    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }

    const reqUrl = new URL(req.url ?? '/', `http://127.0.0.1:${this.port}`)

    if (reqUrl.pathname === '/auth') {
      const providerId = reqUrl.searchParams.get('provider') || 'chatgpt'
      this.serveAuthPage(res, providerId)
      return
    }

    if (reqUrl.pathname === '/api/status') {
      const providerId = reqUrl.searchParams.get('provider') || ''
      const isConnected = this.connectedProviders.has(providerId)
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: true, connected: isConnected }))
      return
    }

    if (reqUrl.pathname === '/api/session' && req.method === 'POST') {
      const body = await this.readBody(req)
      const data = JSON.parse(body || '{}')
      const providerId = data.providerId as string

      if (!providerId) {
        res.writeHead(400, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: false, error: 'Missing providerId' }))
        return
      }

      await this.applySession(providerId, data)
      this.connectedProviders.add(providerId)
      this.store.recordProviderConnection(providerId)
      this.onProviderConnected?.(providerId)

      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: true, message: `Successfully connected ${providerId} to SyncPaws!` }))
      return
    }

    res.writeHead(404, { 'Content-Type': 'text/plain' })
    res.end('Not Found')
  }

  /** Ingest session data from Chrome into Electron partition. */
  /** Ingest session data from Chrome or direct UI input into Electron partition. */
  public async applySession(
    providerId: string,
    data: {
      cookieString?: string
      token?: string
      cookies?: Array<{
        name: string
        value: string
        domain?: string
        path?: string
        secure?: boolean
        httpOnly?: boolean
        expirationDate?: number
      }>
      url?: string
    }
  ): Promise<void> {
    const partition = aiSessionPartition(providerId)
    const partSession = session.fromPartition(partition)

    const domains: Record<string, { domain: string; origin: string }> = {
      chatgpt: { domain: '.chatgpt.com', origin: 'https://chatgpt.com' },
      claude: { domain: '.claude.ai', origin: 'https://claude.ai' },
      gemini: { domain: '.google.com', origin: 'https://gemini.google.com' }
    }

    const target = domains[providerId] || { domain: `.${providerId}.com`, origin: `https://${providerId}.com` }

    // If a full cookie string was passed as token (contains ;)
    if (data.token && data.token.includes(';') && !data.cookieString) {
      data.cookieString = data.token
      data.token = undefined
    }

    // 1. If full cookie objects were passed from Chrome extension
    if (Array.isArray(data.cookies) && data.cookies.length > 0) {
      for (const c of data.cookies) {
        if (!c.name || !c.value) continue

        // Pick the correct matching url for the cookie's domain
        let cookieUrl = target.origin
        if (c.domain) {
          const cleanDomain = c.domain.replace(/^\./, '').toLowerCase()
          if (cleanDomain.includes('openai.com')) {
            cookieUrl = 'https://chat.openai.com'
          } else if (cleanDomain.includes('chatgpt.com')) {
            cookieUrl = 'https://chatgpt.com'
          } else if (cleanDomain.includes('claude.ai')) {
            cookieUrl = 'https://claude.ai'
          } else if (cleanDomain.includes('anthropic.com')) {
            cookieUrl = 'https://claude.ai'
          } else if (cleanDomain.includes('google.com')) {
            cookieUrl = 'https://gemini.google.com'
          }
        }

        const isHostOnly = c.name.startsWith('__Host-') || !c.domain
        const cookieDomain = !isHostOnly && c.domain
          ? c.domain.startsWith('.')
            ? c.domain
            : `.${c.domain}`
          : undefined

        try {
          await partSession.cookies.set({
            url: cookieUrl,
            domain: cookieDomain,
            name: c.name,
            value: c.value,
            path: c.path || '/',
            secure: c.secure ?? true,
            httpOnly: c.httpOnly ?? false,
            expirationDate: c.expirationDate
          })
        } catch {
          // Fallback: set as host cookie on cookieUrl
          try {
            await partSession.cookies.set({
              url: cookieUrl,
              name: c.name,
              value: c.value,
              path: c.path || '/',
              secure: c.secure ?? true,
              httpOnly: c.httpOnly ?? false,
              expirationDate: c.expirationDate
            })
          } catch {
            // ignore
          }
        }
      }
      await partSession.cookies.flushStore()
      this.log.info(`[auth-bridge] Injected & flushed ${data.cookies.length} extension cookies into ${partition}`)
    }

    // 2. If cookieString was provided (from document.cookie in Chrome), parse and inject into partition
    if (data.cookieString) {
      const pairs = data.cookieString.split(';')
      for (const item of pairs) {
        const trimmed = item.trim()
        if (!trimmed) continue
        const eqIdx = trimmed.indexOf('=')
        if (eqIdx <= 0) continue
        const name = trimmed.slice(0, eqIdx).trim()
        let value = trimmed.slice(eqIdx + 1).trim()
        value = value.replace(/^["']|["']$/g, '').trim()

        try {
          await partSession.cookies.set({
            url: target.origin,
            name,
            value,
            path: '/',
            secure: true,
            sameSite: 'no_restriction'
          })
        } catch {
          // try with domain
          try {
            await partSession.cookies.set({
              url: target.origin,
              domain: target.domain,
              name,
              value,
              path: '/',
              secure: true,
              sameSite: 'no_restriction'
            })
          } catch {
            // ignore individual cookie format quirks
          }
        }
      }
    }

    // 3. If an access/session token was passed, set it as a session cookie
    if (data.token) {
      let tokenName = providerId === 'claude' ? 'sessionKey' : '__Secure-next-auth.session-token'
      let tokenValue = data.token.replace(/^["']|["']$/g, '').trim()

      if (tokenValue.includes('=')) {
        const eq = tokenValue.indexOf('=')
        tokenName = tokenValue.slice(0, eq).trim()
        tokenValue = tokenValue.slice(eq + 1).replace(/^["']|["']$/g, '').trim()
      }

      const cookieTargets = [
        target,
        ...(providerId === 'chatgpt' ? [{ domain: '.openai.com', origin: 'https://chat.openai.com' }] : [])
      ]

      for (const t of cookieTargets) {
        try {
          await partSession.cookies.set({
            url: t.origin,
            name: tokenName,
            value: tokenValue,
            path: '/',
            secure: true,
            httpOnly: true
          })
        } catch {
          try {
            await partSession.cookies.set({
              url: t.origin,
              domain: t.domain,
              name: tokenName,
              value: tokenValue,
              path: '/',
              secure: true,
              httpOnly: true
            })
          } catch {
            // ignore
          }
        }
      }
    }

    this.log.info(`[auth-bridge] Injected Chrome browser session into ${partition}`)
  }

  private readBody(req: http.IncomingMessage): Promise<string> {
    return new Promise((resolve, reject) => {
      let data = ''
      req.on('data', (chunk) => {
        data += chunk
      })
      req.on('end', () => resolve(data))
      req.on('error', reject)
    })
  }

  /** Serves the beautiful Chrome companion HTML page. */
  private serveAuthPage(res: http.ServerResponse, providerId: string): void {
    const meta = providerPresentation(providerId)
    const displayName = meta.displayName || providerId.toUpperCase()

    const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Connect ${displayName} — SyncPaws</title>
  <style>
    :root {
      --bg: #0d0e12;
      --card: #16181e;
      --card-subtle: #1f222a;
      --accent: #6366f1;
      --accent-hover: #4f46e5;
      --text: #f3f4f6;
      --muted: #9ca3af;
      --border: #2e3340;
      --success: #10b981;
    }
    body {
      margin: 0;
      padding: 40px 20px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background-color: var(--bg);
      color: var(--text);
      display: flex;
      justify-content: center;
      align-items: center;
      min-height: 80vh;
    }
    .container {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 20px;
      width: 100%;
      max-width: 520px;
      padding: 32px;
      box-shadow: 0 20px 40px rgba(0,0,0,0.5);
    }
    .header {
      display: flex;
      align-items: center;
      gap: 12px;
      margin-bottom: 24px;
    }
    .logo {
      font-size: 28px;
    }
    h1 {
      font-size: 20px;
      margin: 0;
      font-weight: 600;
    }
    .badge {
      font-size: 12px;
      background: var(--card-subtle);
      border: 1px solid var(--border);
      padding: 4px 10px;
      border-radius: 999px;
      color: var(--muted);
      margin-left: auto;
    }
    p {
      color: var(--muted);
      font-size: 14px;
      line-height: 1.5;
      margin-top: 0;
    }
    .step-card {
      background: var(--card-subtle);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 16px;
      margin-bottom: 16px;
    }
    .step-title {
      font-size: 13px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.5px;
      color: var(--muted);
      margin-bottom: 8px;
    }
    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      padding: 10px 18px;
      background: var(--accent);
      color: #fff;
      text-decoration: none;
      border-radius: 10px;
      font-size: 14px;
      font-weight: 500;
      border: none;
      cursor: pointer;
      transition: background 0.2s;
      width: 100%;
      box-sizing: border-box;
    }
    .btn:hover {
      background: var(--accent-hover);
    }
    .btn-secondary {
      background: #2b303c;
      color: #e5e7eb;
    }
    .btn-secondary:hover {
      background: #373e4d;
    }
    .bookmarklet-box {
      border: 1px dashed var(--border);
      background: #111317;
      padding: 14px;
      border-radius: 10px;
      text-align: center;
      margin-top: 10px;
    }
    .bookmarklet-link {
      display: inline-block;
      background: #3b82f6;
      color: #fff;
      font-size: 13px;
      font-weight: 600;
      padding: 8px 16px;
      border-radius: 8px;
      text-decoration: none;
      cursor: grab;
    }
    .or-divider {
      text-align: center;
      font-size: 12px;
      color: var(--muted);
      margin: 16px 0;
      position: relative;
    }
    input[type="text"] {
      width: 100%;
      padding: 10px 12px;
      background: #111317;
      border: 1px solid var(--border);
      border-radius: 8px;
      color: #fff;
      font-size: 13px;
      box-sizing: border-box;
      margin-bottom: 10px;
    }
    #status-success {
      display: none;
      background: rgba(16, 185, 129, 0.15);
      border: 1px solid var(--success);
      color: var(--success);
      padding: 16px;
      border-radius: 12px;
      text-align: center;
      font-weight: 600;
      margin-top: 16px;
      font-size: 15px;
    }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <span class="logo">🐾</span>
      <div>
        <h1>Connect ${displayName}</h1>
        <p style="margin: 2px 0 0 0;">Link your Chrome browser account to SyncPaws</p>
      </div>
      <span class="badge">Chrome Bridge</span>
    </div>

    <!-- 1. SyncPaws Companion Extension -->
    <div class="step-card" style="border: 1px solid #4f46e5;">
      <div class="step-title" style="color: #a5b4fc;">Method 1 — 1-Click SyncPaws Companion (Recommended)</div>
      <p>Ensure you are logged into <strong>${displayName}</strong> in Chrome, then sync with 1 click:</p>
      
      <div style="margin-bottom: 12px;">
        <a href="${providerId === 'chatgpt' ? 'https://chatgpt.com' : providerId === 'claude' ? 'https://claude.ai' : 'https://gemini.google.com'}" target="_blank" style="display: inline-flex; align-items: center; gap: 6px; font-size: 13px; color: #38bdf8; text-decoration: none; font-weight: 500;">
          <span>👉 Open ${displayName} in Chrome to sign in</span>
          <span>↗</span>
        </a>
      </div>

      <div id="ext-status" style="font-size: 13px; color: var(--muted); padding: 10px 12px; background: #111317; border-radius: 8px; border: 1px solid var(--border); display: flex; align-items: center; gap: 8px;">
        <span id="ext-indicator" style="width: 8px; height: 8px; border-radius: 50%; background: #6b7280;"></span>
        <span id="ext-text">Checking for SyncPaws Companion extension…</span>
      </div>

      <button id="ext-sync-btn" type="button" class="btn" style="margin-top: 10px; display: none; padding: 12px; font-weight: 600;">
        🐾 1-Click Sync ${displayName} From Chrome
      </button>

      <div id="ext-install-guide" style="margin-top: 12px; display: none; font-size: 12px; color: var(--muted); border-top: 1px dashed var(--border); pt-2;">
        <p style="margin: 8px 0 4px 0; font-weight: 600; color: #e5e7eb;">How to load the Companion extension in Chrome:</p>
        <ol style="margin: 4px 0 0 16px; padding: 0; line-height: 1.5;">
          <li>Open <code style="background:#111;padding:1px 5px;border-radius:4px;color:#a5b4fc;">chrome://extensions</code></li>
          <li>Turn on <strong>Developer mode</strong> (top right)</li>
          <li>Click <strong>Load unpacked</strong> & choose: <br><code style="background:#111;padding:1px 5px;border-radius:4px;color:#38bdf8;word-break:break-all;">f:\\SyncPaws\\extension\\syncpaws-companion</code></li>
        </ol>
      </div>
    </div>

    <!-- 2. Manual Paste Fallback -->
    <div class="step-card">
      <div class="step-title">Method 2 — Paste Session Token or Cookie String</div>
      <p style="margin-bottom: 10px;">If not using the extension, paste your session cookie or token from Chrome:</p>
      <form id="token-form">
        <input type="text" id="token-input" placeholder="Paste session token or cookie string here…" />
        <button type="submit" class="btn btn-secondary">Connect Manually</button>
      </form>
    </div>

    <!-- 3. Bookmarklet -->
    <div class="step-card">
      <div class="step-title">Method 3 — Bookmarklet</div>
      <p>Drag this button to your bookmarks bar, open ${displayName}, and click it:</p>
      <p style="margin: 6px 0 10px 0; font-size: 12px; color: #f59e0b;">
        ⚠️ Last resort. A bookmarklet runs as page script, so it cannot see
        <code style="background:#111;padding:1px 5px;border-radius:4px;">HttpOnly</code> cookies — and
        every provider's actual session token is one. Use Method 1 (extension) or copy the
        <code style="background:#111;padding:1px 5px;border-radius:4px;">Cookie</code> request header from
        Chrome's DevTools into Method 2 instead.
      </p>
      <div class="bookmarklet-box">
        <a class="bookmarklet-link" href="javascript:(function(){const token=(document.cookie.match(/(__Secure-next-auth\\.session-token|sessionKey)=([^;]+)/)||[])[2]||'';fetch('http://127.0.0.1:${this.port}/api/session',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({providerId:'${providerId}',cookieString:document.cookie,token:token,url:location.href})}).then(r=>r.json()).then(d=>{if(d.ok){alert('🐾 SyncPaws: Successfully connected ${displayName}!');}else{alert('Sync error: '+(d.error||'Unknown'));}}).catch(e=>alert('Sync error: '+e.message));})();" title="Drag to Bookmarks Bar">
          🐾 Sync ${displayName} to SyncPaws
        </a>
      </div>
    </div>

    <div id="status-success">
      🎉 Successfully Connected ${displayName} to SyncPaws!<br>
      <span style="font-size: 13px; font-weight: normal; opacity: 0.9; display: block; margin-top: 6px;">SyncPaws is now verified and active. You can close this tab and chat with ${displayName} in SyncPaws!</span>
    </div>
  </div>

  <script>
    const form = document.getElementById('token-form');
    const input = document.getElementById('token-input');
    const successBox = document.getElementById('status-success');
    const extIndicator = document.getElementById('ext-indicator');
    const extText = document.getElementById('ext-text');
    const extSyncBtn = document.getElementById('ext-sync-btn');
    const extInstallGuide = document.getElementById('ext-install-guide');

    let extensionAvailable = false;
    window.addEventListener('message', (event) => {
      if (event.data && event.data.type === 'SYNCPAWS_EXTENSION_READY') {
        extensionAvailable = true;
        extIndicator.style.background = '#10b981';
        extText.innerText = 'SyncPaws Companion extension connected! Ready to sync.';
        extSyncBtn.style.display = 'flex';
        extInstallGuide.style.display = 'none';
        triggerExtSync();
      }
      if (event.data && event.data.type === 'SYNCPAWS_SYNC_RESULT') {
        if (event.data.result && event.data.result.ok) {
          showSuccess();
        } else {
          extText.innerText = 'Sync notice: ' + ((event.data.result && event.data.result.error) || 'Please make sure you are signed in to ${displayName} in Chrome.');
          extText.style.color = '#f59e0b';
        }
      }
    });

    function triggerExtSync() {
      extText.innerText = 'Syncing ${displayName} session from Chrome to SyncPaws…';
      window.postMessage({ type: 'SYNCPAWS_TRIGGER_SYNC', providerId: '${providerId}' }, '*');
    }

    extSyncBtn.addEventListener('click', triggerExtSync);

    setTimeout(() => {
      if (!extensionAvailable) {
        extText.innerText = 'Extension not detected. Follow steps below to load it once:';
        extInstallGuide.style.display = 'block';
      }
    }, 1200);

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const val = input.value.trim();
      if (!val) return;

      try {
        const isCookie = val.includes('=');
        const res = await fetch('/api/session', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            providerId: '${providerId}',
            cookieString: isCookie ? val : '',
            token: isCookie ? '' : val
          })
        });
        const data = await res.json();
        if (data.ok) {
          showSuccess();
        } else {
          alert('Error: ' + (data.error || 'Failed to connect'));
        }
      } catch (err) {
        alert('Connection error: ' + err.message);
      }
    });

    function showSuccess() {
      successBox.style.display = 'block';
      setTimeout(() => {
        window.close();
      }, 3500);
    }

    setInterval(async () => {
      try {
        const r = await fetch('/api/status?provider=${providerId}');
        const d = await r.json();
        if (d.connected) {
          showSuccess();
        }
      } catch {}
    }, 1500);
  </script>
</body>
</html>`

    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end(html)
  }
}
