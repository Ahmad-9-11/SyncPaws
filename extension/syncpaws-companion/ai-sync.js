// Content script running on AI web pages in Chrome to trigger auto-sync to SyncPaws
(function () {
  const host = window.location.hostname
  let providerId = null

  if (host.includes('chatgpt.com') || host.includes('openai.com')) {
    providerId = 'chatgpt'
  } else if (host.includes('claude.ai')) {
    providerId = 'claude'
  } else if (host.includes('gemini.google.com')) {
    providerId = 'gemini'
  }

  if (!providerId) return

  // Trigger sync after page settles
  setTimeout(() => {
    try {
      chrome.runtime.sendMessage({ action: 'syncProvider', providerId, silent: true }, (res) => {
        if (chrome.runtime.lastError) {
          // ignore if app is closed
          return
        }
        if (res && res.ok) {
          console.log(`[SyncPaws Companion] Auto-synced ${providerId} session to desktop app`)
        }
      })
    } catch {}
  }, 2000)
})()
