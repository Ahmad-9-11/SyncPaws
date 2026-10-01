const statusMsg = document.getElementById('status-msg');
const buttons = document.querySelectorAll('.btn');

buttons.forEach((btn) => {
  btn.addEventListener('click', async () => {
    const providerId = btn.getAttribute('data-provider');
    statusMsg.innerText = `Syncing ${providerId}…`;
    statusMsg.style.color = '#6366f1';

    try {
      chrome.runtime.sendMessage({ action: 'syncProvider', providerId }, (response) => {
        if (response && response.ok) {
          statusMsg.innerText = `✓ ${providerId} connected to SyncPaws!`;
          statusMsg.style.color = '#10b981';
          setTimeout(() => window.close(), 2000);
        } else {
          statusMsg.innerText = (response && response.error) || 'Failed to sync. Make sure SyncPaws is running.';
          statusMsg.style.color = '#ef4444';
        }
      });
    } catch (err) {
      statusMsg.innerText = 'Error: ' + err.message;
      statusMsg.style.color = '#ef4444';
    }
  });
});
