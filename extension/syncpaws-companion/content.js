// Content script running on SyncPaws local bridge page
window.postMessage({ type: 'SYNCPAWS_EXTENSION_READY' }, '*')

window.addEventListener('message', async (event) => {
  if (event.data && event.data.type === 'SYNCPAWS_TRIGGER_SYNC') {
    const providerId = event.data.providerId
    try {
      chrome.runtime.sendMessage({ action: 'syncProvider', providerId }, (response) => {
        window.postMessage({ type: 'SYNCPAWS_SYNC_RESULT', result: response }, '*')
      })
    } catch (err) {
      window.postMessage({ type: 'SYNCPAWS_SYNC_RESULT', result: { ok: false, error: err.message } }, '*')
    }
  }
})
