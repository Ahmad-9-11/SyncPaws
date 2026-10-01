// Background service worker for SyncPaws Companion
const CONFIGS = {
  chatgpt: {
    urls: ['https://chatgpt.com/', 'https://chat.openai.com/'],
    domains: ['chatgpt.com', 'openai.com']
  },
  claude: {
    urls: ['https://claude.ai/'],
    domains: ['claude.ai', 'anthropic.com']
  },
  gemini: {
    urls: ['https://gemini.google.com/'],
    domains: ['google.com', 'gemini.google.com']
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message.action === 'syncProvider') {
    handleSync(message.providerId)
      .then((res) => sendResponse({ ok: true, data: res }))
      .catch((err) => sendResponse({ ok: false, error: err.message }))
    return true // async response
  }
})

async function handleSync(providerId) {
  const cfg = CONFIGS[providerId] || {
    urls: [`https://${providerId}.com/`],
    domains: [`${providerId}.com`]
  }

  const cookieMap = new Map()

  // 1. Collect cookies by URL (captures host-only and path-specific cookies)
  for (const url of cfg.urls) {
    try {
      const list = await chrome.cookies.getAll({ url })
      for (const c of list) {
        cookieMap.set(`${c.domain}|${c.name}|${c.path}`, c)
      }
    } catch {}
  }

  // 2. Collect cookies by Domain (captures domain-wide parent cookies)
  for (const domain of cfg.domains) {
    try {
      const list = await chrome.cookies.getAll({ domain })
      for (const c of list) {
        cookieMap.set(`${c.domain}|${c.name}|${c.path}`, c)
      }
    } catch {}
  }

  const allCookies = Array.from(cookieMap.values())

  if (allCookies.length === 0) {
    throw new Error(
      `No active cookies found for ${providerId}. Please open Chrome and log in to ${providerId} first!`
    )
  }

  // 3. Confirm presence of login tokens
  let hasSession = false
  if (providerId === 'chatgpt') {
    hasSession = allCookies.some(
      (c) =>
        c.name.includes('session-token') ||
        c.name.includes('next-auth') ||
        c.name === 'oai-did' ||
        c.name.includes('cf_clearance')
    )
  } else if (providerId === 'claude') {
    hasSession = allCookies.some(
      (c) =>
        c.name === 'sessionKey' ||
        c.name.includes('anthropic') ||
        c.name.includes('intercom')
    )
  } else if (providerId === 'gemini') {
    hasSession = allCookies.some(
      (c) =>
        c.name === 'SID' ||
        c.name === 'HSID' ||
        c.name === 'SSID' ||
        c.name.includes('1PSID') ||
        c.name.includes('3PSID') ||
        c.name === 'OSID'
    )
  }

  if (!hasSession) {
    throw new Error(
      `You are not signed in to ${providerId} in Chrome yet. Please sign in on ${cfg.urls[0]} first!`
    )
  }

  const payload = {
    providerId,
    confirmedLoggedIn: true,
    cookies: allCookies.map((c) => ({
      name: c.name,
      value: c.value,
      domain: c.domain,
      path: c.path,
      secure: c.secure,
      httpOnly: c.httpOnly,
      sameSite: c.sameSite,
      expirationDate: c.expirationDate
    }))
  }

  const port = 49210
  const response = await fetch(`http://127.0.0.1:${port}/api/session`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  })

  if (!response.ok) {
    const txt = await response.text()
    throw new Error(`SyncPaws responded with status ${response.status}: ${txt}`)
  }

  return await response.json()
}

// Auto-sync on cookie changes
let syncDebounceTimer = null
chrome.cookies.onChanged.addListener((changeInfo) => {
  if (changeInfo.removed) return
  const cookie = changeInfo.cookie
  const domain = cookie.domain || ''

  let targetProvider = null
  if (domain.includes('chatgpt.com') || domain.includes('openai.com')) {
    targetProvider = 'chatgpt'
  } else if (domain.includes('claude.ai') || domain.includes('anthropic.com')) {
    targetProvider = 'claude'
  } else if (domain.includes('google.com')) {
    targetProvider = 'gemini'
  }

  if (targetProvider) {
    clearTimeout(syncDebounceTimer)
    syncDebounceTimer = setTimeout(() => {
      handleSync(targetProvider).catch(() => {})
    }, 2000)
  }
})
