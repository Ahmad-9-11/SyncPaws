/**
 * Live DOM diagnostic — throwaway tool, not part of the app.
 *
 * Loads the real logged-in sessions (persist:whatsapp / persist:instagram) in a
 * HIDDEN window, i.e. under exactly the conditions the app uses, and reports
 * ground truth: which selectors match, what the rows look like, and whether
 * text input actually works without OS focus.
 *
 *   npx electron scripts/diagnose-platforms.cjs [whatsapp|instagram|telegram]
 */
const { app, BrowserWindow, session } = require('electron')
const path = require('path')
const fs = require('fs')

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36'

const WHICH = (process.argv.slice(2).find((a) => !a.startsWith('-')) || 'all').toLowerCase()
const OUT = []
const say = (...parts) => {
  const line = parts.join(' ')
  OUT.push(line)
  process.stdout.write(line + '\n')
}

app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion')

function makeWindow(partition) {
  const ses = session.fromPartition(partition)
  ses.setUserAgent(UA)
  const win = new BrowserWindow({
    width: 1280,
    height: 900,
    show: false, // reproduce production conditions
    webPreferences: {
      partition,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false
    }
  })
  win.webContents.setUserAgent(UA)
  return win
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function evaluate(wc, code) {
  try {
    return await wc.executeJavaScript(`(async () => { ${code} })()`, true)
  } catch (err) {
    return { __error: String(err && err.message ? err.message : err) }
  }
}

/** Report which of a list of selectors currently match, and how many. */
const PROBE = (selectors) => `
  const out = {};
  for (const sel of ${JSON.stringify(selectors)}) {
    try { out[sel] = document.querySelectorAll(sel).length } catch (e) { out[sel] = 'BAD SELECTOR' }
  }
  return out;`

function reportProbe(title, probe) {
  say('  ' + title)
  if (!probe || probe.__error) {
    say('    !! eval failed: ' + (probe && probe.__error))
    return
  }
  for (const [sel, count] of Object.entries(probe)) {
    say(`    ${count === 0 ? ' ' : '*'} ${String(count).padStart(4)}  ${sel}`)
  }
}

// --- CDP input helpers (the thing under test) -------------------------------

function cdpAttach(wc) {
  try {
    if (!wc.debugger.isAttached()) wc.debugger.attach('1.3')
    return true
  } catch (err) {
    say('  !! debugger attach failed: ' + err.message)
    return false
  }
}

async function cdpInsertText(wc, text) {
  await wc.debugger.sendCommand('Input.insertText', { text })
}

/**
 * The central question: can we get text into a contenteditable in a window that
 * has never been shown? Tries execCommand (what the app does today) and CDP
 * Input.insertText (the proposed fix) on the same element.
 */
async function testInput(wc, label, selectorList) {
  say('')
  say(`  --- input test: ${label} ---`)
  const found = await evaluate(
    wc,
    `for (const sel of ${JSON.stringify(selectorList)}) {
       const el = document.querySelector(sel);
       if (el) return { sel, tag: el.tagName, editable: !!el.isContentEditable, type: el.type || null };
     }
     return null;`
  )
  if (!found || found.__error) {
    say('    element not found: ' + JSON.stringify(found))
    return null
  }
  say(`    target: ${found.sel}  <${found.tag}> contentEditable=${found.editable} type=${found.type}`)

  const focusState = await evaluate(
    wc,
    `return { docHasFocus: document.hasFocus(), visibility: document.visibilityState };`
  )
  say(`    document.hasFocus()=${focusState.docHasFocus} visibilityState=${focusState.visibility}`)

  // 1. The app's current approach.
  const legacy = await evaluate(
    wc,
    `const el = document.querySelector(${JSON.stringify(found.sel)});
     el.focus();
     let ok = null;
     if (el.isContentEditable) {
       el.textContent = '';
       ok = document.execCommand('insertText', false, 'ZZTEST1');
       el.dispatchEvent(new InputEvent('input', { bubbles: true, data: 'ZZTEST1' }));
     } else {
       const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
       Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, 'ZZTEST1');
       el.dispatchEvent(new Event('input', { bubbles: true }));
       ok = 'n/a';
     }
     await new Promise((r) => setTimeout(r, 400));
     const read = el.isContentEditable ? el.textContent : el.value;
     return { execCommandReturned: ok, valueAfter: read, activeIsTarget: document.activeElement === el };`
  )
  say(
    `    execCommand: returned=${legacy.execCommandReturned} value="${legacy.valueAfter}" focused=${legacy.activeIsTarget}`
  )

  // 2. The proposed approach.
  let cdp = { valueAfter: '(not attempted)' }
  if (cdpAttach(wc)) {
    await evaluate(
      wc,
      `const el = document.querySelector(${JSON.stringify(found.sel)});
       el.focus();
       if (el.isContentEditable) {
         el.textContent = '';
         const r = document.createRange(); r.selectNodeContents(el);
         const s = getSelection(); s.removeAllRanges(); s.addRange(r);
       } else if (el.select) { el.select(); }
       return true;`
    )
    try {
      await cdpInsertText(wc, 'ZZTEST2')
      await sleep(500)
      cdp = await evaluate(
        wc,
        `const el = document.querySelector(${JSON.stringify(found.sel)});
         return { valueAfter: el.isContentEditable ? el.textContent : el.value };`
      )
    } catch (err) {
      cdp = { valueAfter: 'ERROR: ' + err.message }
    }
  }
  say(`    CDP Input.insertText: value="${cdp.valueAfter}"`)

  const cdpWorks = String(cdp.valueAfter).includes('ZZTEST2')
  const verdict = cdpWorks
    ? 'CDP WORKS'
    : String(legacy.valueAfter).includes('ZZTEST1')
      ? 'execCommand works, CDP does not'
      : 'BOTH FAIL'
  say(`    => ${verdict}`)

  // Clean up so we don't leave junk in the user's search box.
  await evaluate(
    wc,
    `const el = document.querySelector(${JSON.stringify(found.sel)});
     if (el.isContentEditable) el.textContent = '';
     else { const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
            Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ''); }
     el.dispatchEvent(new Event('input', { bubbles: true }));
     return true;`
  )
  return { selector: found.sel, cdpWorks }
}

// --- WhatsApp ---------------------------------------------------------------

async function diagnoseWhatsApp() {
  say('')
  say('==================== WHATSAPP ====================')
  const win = makeWindow('persist:whatsapp')
  const wc = win.webContents
  await win.loadURL('https://web.whatsapp.com/')
  say('loaded, waiting 25s for boot/decrypt...')
  await sleep(25000)

  say('url: ' + wc.getURL())
  say('title: ' + wc.getTitle())

  reportProbe(
    'login markers (app expects one of these):',
    await evaluate(
      wc,
      PROBE([
        '#pane-side',
        'div[aria-label="Chat list"]',
        'header [data-icon="menu"]',
        '#app',
        '[data-testid="chat-list"]',
        'div[role="grid"]',
        '#side',
        'header [data-icon="new-chat-outline"]',
        '[aria-label="Chats"]'
      ])
    )
  )
  reportProbe(
    'logged-OUT markers:',
    await evaluate(
      wc,
      PROBE([
        'canvas[aria-label*="Scan"]',
        '[data-testid="qrcode"]',
        'div[data-ref]',
        'div[aria-label="Scan me!"]',
        'canvas',
        '[data-icon="intro-md-beta-logo-dark"]'
      ])
    )
  )
  reportProbe(
    'chat rows:',
    await evaluate(
      wc,
      PROBE([
        '#pane-side div[role="listitem"]',
        '#pane-side [role="listitem"]',
        'div[role="listitem"]',
        '#pane-side div[role="row"]',
        '[data-testid="cell-frame-container"]',
        '#pane-side [role="gridcell"]'
      ])
    )
  )
  reportProbe(
    'search box:',
    await evaluate(
      wc,
      PROBE([
        'div[contenteditable="true"][data-tab="3"]',
        'div[title="Search input textbox"]',
        '[data-testid="chat-list-search"]',
        'div[contenteditable="true"]',
        'button[aria-label="Search or start a new chat"]',
        '[aria-label="Search input textbox"]',
        'div[contenteditable="true"][role="textbox"]'
      ])
    )
  )

  // What does a row actually look like? This drives the scrape selectors.
  const sample = await evaluate(
    wc,
    `const rows = Array.from(document.querySelectorAll('#pane-side div[role="listitem"], #pane-side [role="listitem"]'));
     return {
       count: rows.length,
       names: rows.slice(0, 15).map((r) => {
         const t = r.querySelector('span[title]');
         return {
           title: t ? t.getAttribute('title') : null,
           spans: Array.from(r.querySelectorAll('span[dir]')).slice(0, 4).map((s) => s.textContent.trim()).filter(Boolean),
           text: r.innerText.replace(/\\n/g, ' | ').slice(0, 110)
         };
       })
     };`
  )
  say('')
  say('  --- visible chat rows (' + (sample.count !== undefined ? sample.count : '?') + ') ---')
  if (sample.names) {
    for (const n of sample.names) {
      say(`    title=${JSON.stringify(n.title)} spans=${JSON.stringify(n.spans)}`)
    }
  } else {
    say('    ' + JSON.stringify(sample).slice(0, 400))
  }

  const inputResult = await testInput(wc, 'whatsapp search box', [
    'div[contenteditable="true"][data-tab="3"]',
    'div[title="Search input textbox"]',
    '[data-testid="chat-list-search"]',
    'div[contenteditable="true"][role="textbox"]'
  ])

  // Now the real question: can we search for "Basitt"?
  if (inputResult && inputResult.cdpWorks) {
    say('')
    say('  --- live search for "Basitt" via CDP ---')
    await evaluate(
      wc,
      `const el = document.querySelector(${JSON.stringify(inputResult.selector)});
       el.focus();
       el.textContent = '';
       const r = document.createRange(); r.selectNodeContents(el);
       const s = getSelection(); s.removeAllRanges(); s.addRange(r);
       return true;`
    )
    await cdpInsertText(wc, 'Basitt')
    await sleep(2500)
    const hits = await evaluate(
      wc,
      `const rows = Array.from(document.querySelectorAll('#pane-side div[role="listitem"], #pane-side [role="listitem"]'));
       return rows.slice(0, 12).map((r) => {
         const t = r.querySelector('span[title]');
         return { title: t ? t.getAttribute('title') : null, text: r.innerText.replace(/\\n/g, ' | ').slice(0, 100) };
       });`
    )
    say('    results: ' + JSON.stringify(hits, null, 1))
    // Reset the search box so we leave the account as we found it.
    await evaluate(
      wc,
      `const el = document.querySelector(${JSON.stringify(inputResult.selector)});
       el.focus(); el.textContent = '';
       el.dispatchEvent(new InputEvent('input', { bubbles: true }));
       el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
       return true;`
    )
  }

  win.destroy()
}

// --- Instagram --------------------------------------------------------------

async function diagnoseInstagram() {
  say('')
  say('==================== INSTAGRAM ====================')
  const win = makeWindow('persist:instagram')
  const wc = win.webContents
  await win.loadURL('https://www.instagram.com/direct/inbox/')
  say('loaded, waiting 15s...')
  await sleep(15000)
  say('url: ' + wc.getURL())
  say('title: ' + wc.getTitle())

  const ses = session.fromPartition('persist:instagram')
  const cookies = await ses.cookies.get({ name: 'sessionid' })
  say('sessionid cookie present: ' + cookies.length)
  const ds = await ses.cookies.get({ name: 'ds_user_id' })
  say('ds_user_id: ' + (ds[0] ? ds[0].value : 'none'))

  reportProbe(
    'inbox thread rows:',
    await evaluate(
      wc,
      PROBE([
        'div[role="listitem"]',
        'div[role="list"] > div',
        'a[href^="/direct/t/"]',
        'div[role="grid"] div[role="button"]',
        '[aria-label="Chats"] div[role="button"]',
        'div[role="list"] div[role="button"]'
      ])
    )
  )
  reportProbe(
    'new-message entry points:',
    await evaluate(
      wc,
      PROBE([
        'svg[aria-label="New message"]',
        'div[role="button"][aria-label="New message"]',
        'a[href="/direct/new/"]',
        'svg[aria-label="New Message"]'
      ])
    )
  )

  const threads = await evaluate(
    wc,
    `const rows = Array.from(document.querySelectorAll('div[role="listitem"], a[href^="/direct/t/"]'));
     return rows.slice(0, 15).map((r) => {
       const link = r.matches('a[href^="/direct/t/"]') ? r : r.querySelector('a[href^="/direct/t/"]');
       return {
         href: link ? link.getAttribute('href') : null,
         img: !!r.querySelector('img'),
         text: r.innerText.replace(/\\n/g, ' | ').slice(0, 100)
       };
     });`
  )
  say('')
  say('  --- inbox threads ---')
  if (Array.isArray(threads)) {
    for (const t of threads) say('    ' + JSON.stringify(t))
  } else {
    say('    ' + JSON.stringify(threads).slice(0, 400))
  }

  // Instagram exposes a real search endpoint to the logged-in session — far more
  // reliable than driving the picker. Test whether it answers for this account.
  for (const q of ['nomiherex00', 'sweatheard']) {
    say('')
    say(`  --- topsearch API for "${q}" ---`)
    const api = await evaluate(
      wc,
      `try {
         const res = await fetch('/web/search/topsearch/?context=blended&query=${q}&rank_token=0.1', {
           headers: { 'X-IG-App-ID': '936619743392459', 'X-Requested-With': 'XMLHttpRequest' },
           credentials: 'include'
         });
         if (!res.ok) return { status: res.status, body: (await res.text()).slice(0, 200) };
         const json = await res.json();
         return { status: res.status, users: (json.users || []).slice(0, 5).map((u) => ({
           pk: u.user && u.user.pk, username: u.user && u.user.username,
           full_name: u.user && u.user.full_name })) };
       } catch (e) { return { error: String(e) } }`
    )
    say('    ' + JSON.stringify(api, null, 1))
  }

  win.destroy()
}

// --- Telegram ---------------------------------------------------------------

async function diagnoseTelegram() {
  say('')
  say('==================== TELEGRAM ====================')
  const win = makeWindow('persist:telegram')
  const wc = win.webContents
  await win.loadURL('https://web.telegram.org/a/')
  say('loaded, waiting 15s...')
  await sleep(15000)
  say('url: ' + wc.getURL())
  reportProbe(
    'login markers:',
    await evaluate(
      wc,
      PROBE([
        '#LeftColumn .chat-list',
        '.chat-list .ListItem',
        '#LeftColumn',
        '.ChatList',
        '#column-left .chatlist',
        '#auth-phone-number',
        '.Auth'
      ])
    )
  )
  reportProbe(
    'search box:',
    await evaluate(
      wc,
      PROBE([
        'input[placeholder="Search"]',
        '#telegram-search-input',
        '.SearchInput input',
        'input.form-control'
      ])
    )
  )
  win.destroy()
}

app.whenReady().then(async () => {
  try {
    if (WHICH === 'all' || WHICH === 'whatsapp') await diagnoseWhatsApp()
    if (WHICH === 'all' || WHICH === 'instagram') await diagnoseInstagram()
    if (WHICH === 'all' || WHICH === 'telegram') await diagnoseTelegram()
  } catch (err) {
    say('FATAL: ' + (err && err.stack ? err.stack : err))
  }
  fs.writeFileSync(path.join(__dirname, `diag-${WHICH}.txt`), OUT.join('\n'))
  app.exit(0)
})
