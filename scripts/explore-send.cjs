/**
 * Send-path explorer. Answers: how do you open a chat, where is the composer,
 * and does CDP typing reach it — all in a HIDDEN window.
 *
 * TYPES A PROBE STRING BUT NEVER SENDS. The composer is cleared afterwards.
 *
 *   npx electron scripts/explore-send.cjs whatsapp --user-data-dir=<real dir>
 */
const { app, BrowserWindow, session } = require('electron')
const path = require('path')
const fs = require('fs')

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36'
const WHICH = (process.argv.slice(2).find((a) => !a.startsWith('-')) || 'whatsapp').toLowerCase()
const OUT = []
const say = (...p) => {
  const line = p.join(' ')
  OUT.push(line)
  process.stdout.write(line + '\n')
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion')

function makeWindow(partition) {
  session.fromPartition(partition).setUserAgent(UA)
  const win = new BrowserWindow({
    width: 1280,
    height: 900,
    show: false,
    webPreferences: { partition, contextIsolation: true, backgroundThrottling: false }
  })
  win.webContents.setUserAgent(UA)
  return win
}

async function ev(wc, code) {
  try {
    return await wc.executeJavaScript(`(async () => { ${code} })()`, true)
  } catch (err) {
    return { __error: String(err && err.message ? err.message : err) }
  }
}

const DESCRIBE = `
  const desc = (el) => {
    if (!el) return 'null';
    const attrs = ['id','role','aria-label','aria-placeholder','placeholder','title','type','data-tab','data-testid','data-icon','contenteditable','name','href'];
    let s = el.tagName.toLowerCase();
    for (const a of attrs) { const v = el.getAttribute && el.getAttribute(a);
      if (v) s += '[' + a + '=' + JSON.stringify(v.slice(0,60)) + ']'; }
    return s;
  };
`

function cdp(wc) {
  if (!wc.debugger.isAttached()) wc.debugger.attach('1.3')
  return wc.debugger
}
const insertText = (wc, text) => cdp(wc).sendCommand('Input.insertText', { text })
async function key(wc, k, code, vk) {
  for (const type of ['keyDown', 'keyUp']) {
    await cdp(wc).sendCommand('Input.dispatchKeyEvent', {
      type,
      key: k,
      code,
      windowsVirtualKeyCode: vk,
      nativeVirtualKeyCode: vk
    })
  }
}
async function mouseAt(wc, x, y) {
  for (const type of ['mousePressed', 'mouseReleased']) {
    await cdp(wc).sendCommand('Input.dispatchMouseEvent', {
      type,
      x,
      y,
      button: 'left',
      clickCount: 1,
      buttons: type === 'mousePressed' ? 1 : 0
    })
  }
}

/** Is a chat currently open? Reports whatever composer-ish thing exists. */
const CHAT_STATE = `
  ${DESCRIBE}
  const composer = document.querySelector('#main footer div[contenteditable="true"], footer div[contenteditable="true"], #main div[contenteditable="true"][role="textbox"]');
  const header = document.querySelector('#main header span[title], header span[title]');
  return { open: !!composer, composer: desc(composer), header: header ? header.getAttribute('title') : null,
           mainPresent: !!document.querySelector('#main') };`

async function whatsapp() {
  const win = makeWindow('persist:whatsapp')
  const wc = win.webContents
  await win.loadURL('https://web.whatsapp.com/')
  for (let i = 0; i < 45; i++) {
    if ((await ev(wc, `return !!document.querySelector('#pane-side')`)) === true) break
    await sleep(1000)
  }
  await sleep(3000)
  say('chat list ready')

  const SEARCH = 'input[data-tab="3"], input[aria-label="Search or start a new chat"], #pane-side input[type="text"]'

  // Search for the target contact.
  await ev(
    wc,
    `const box = document.querySelector(${JSON.stringify(SEARCH)});
     box.focus(); box.select && box.select(); return true;`
  )
  await insertText(wc, 'Basit')
  await sleep(2600)

  const hits = await ev(
    wc,
    `const rows = Array.from(document.querySelectorAll('#pane-side div[role="row"]'));
     return rows.map((r, i) => {
       const t = r.querySelector('span[title]:not([data-testid="last-msg-status"])');
       const rect = r.getBoundingClientRect();
       return { i, title: t ? t.getAttribute('title') : null, y: Math.round(rect.top + rect.height/2),
                x: Math.round(rect.left + rect.width/2), h: Math.round(rect.height) };
     }).filter((r) => r.title);`
  )
  say('search hits: ' + JSON.stringify(hits))

  const target = Array.isArray(hits) ? hits.find((h) => /^Basit$/i.test(h.title || '')) || hits[0] : null
  if (!target) {
    say('no target row; aborting')
    win.destroy()
    return
  }
  say('targeting row ' + JSON.stringify(target))

  // Try each open strategy in turn, stopping at the first that opens a chat.
  const strategies = [
    [
      'row.click()',
      `const rows = Array.from(document.querySelectorAll('#pane-side div[role="row"]'));
       const r = rows[${target.i}]; if (!r) return false; r.click(); return true;`
    ],
    [
      'title span .click()',
      `const rows = Array.from(document.querySelectorAll('#pane-side div[role="row"]'));
       const t = rows[${target.i}] && rows[${target.i}].querySelector('span[title]');
       if (!t) return false; t.click(); return true;`
    ],
    [
      'synthetic pointer+mouse sequence on row',
      `const rows = Array.from(document.querySelectorAll('#pane-side div[role="row"]'));
       const r = rows[${target.i}]; if (!r) return false;
       const cell = r.querySelector('[role="gridcell"]') || r;
       const rect = cell.getBoundingClientRect();
       const opts = { bubbles: true, cancelable: true, composed: true, view: window,
                      clientX: rect.left + rect.width/2, clientY: rect.top + rect.height/2, button: 0 };
       for (const type of ['pointerover','pointerenter','pointerdown','mousedown','pointerup','mouseup','click']) {
         const Ctor = type.startsWith('pointer') ? PointerEvent : MouseEvent;
         cell.dispatchEvent(new Ctor(type, opts));
       }
       return true;`
    ]
  ]

  let opened = null
  for (const [name, code] of strategies) {
    const ran = await ev(wc, code)
    await sleep(2200)
    const state = await ev(wc, CHAT_STATE)
    say(`  strategy "${name}": ran=${JSON.stringify(ran)} -> ${JSON.stringify(state)}`)
    if (state && state.open) {
      opened = { name, state }
      break
    }
  }

  // CDP mouse click at real coordinates — works even with no OS focus.
  if (!opened) {
    say(`  strategy "CDP dispatchMouseEvent at (${target.x},${target.y})"`)
    await mouseAt(wc, target.x, target.y)
    await sleep(2400)
    const state = await ev(wc, CHAT_STATE)
    say('    -> ' + JSON.stringify(state))
    if (state && state.open) opened = { name: 'cdp mouse', state }
  }

  // Keyboard: WhatsApp moves selection into results with ArrowDown, opens on Enter.
  if (!opened) {
    say('  strategy "ArrowDown + Enter in search box"')
    await ev(wc, `document.querySelector(${JSON.stringify(SEARCH)}).focus(); return true;`)
    await key(wc, 'ArrowDown', 'ArrowDown', 40)
    await sleep(400)
    await key(wc, 'Enter', 'Enter', 13)
    await sleep(2400)
    const state = await ev(wc, CHAT_STATE)
    say('    -> ' + JSON.stringify(state))
    if (state && state.open) opened = { name: 'arrowdown+enter', state }
  }

  if (!opened) {
    say('!! NO STRATEGY OPENED A CHAT')
    const dump = await ev(
      wc,
      `${DESCRIBE}
       return { editables: Array.from(document.querySelectorAll('[contenteditable="true"]')).map(desc),
                main: desc(document.querySelector('#main')),
                bodyText: document.body.innerText.replace(/\\n/g,' | ').slice(0, 300) };`
    )
    say('  ' + JSON.stringify(dump, null, 1))
    win.destroy()
    return
  }

  say('')
  say('*** OPENED via ' + opened.name + ' -> chat "' + opened.state.header + '"')

  // Full composer + send-button inventory.
  const composerInfo = await ev(
    wc,
    `${DESCRIBE}
     const cands = ['#main footer div[contenteditable="true"]','footer div[contenteditable="true"]',
                    'div[contenteditable="true"][role="textbox"]','[aria-placeholder="Type a message"]',
                    '[aria-label="Type a message"]','#main div[contenteditable="true"]'];
     const found = {};
     for (const c of cands) { const el = document.querySelector(c); found[c] = el ? desc(el) : null; }
     const sends = Array.from(document.querySelectorAll('button, [role="button"], [data-icon]')).filter((el) => {
       const s = ((el.getAttribute('aria-label')||'') + ' ' + (el.getAttribute('data-icon')||'')).toLowerCase();
       return s.includes('send');
     }).slice(0, 8).map(desc);
     return { candidates: found, sendButtons: sends };`
  )
  say('  composer candidates: ' + JSON.stringify(composerInfo.candidates, null, 1))
  say('  send buttons (before typing): ' + JSON.stringify(composerInfo.sendButtons))

  // Does CDP typing reach the contenteditable composer?
  const focused = await ev(
    wc,
    `${DESCRIBE}
     const c = document.querySelector('#main footer div[contenteditable="true"], footer div[contenteditable="true"]');
     if (!c) return { found: false };
     c.focus();
     const r = document.createRange(); r.selectNodeContents(c);
     const s = getSelection(); s.removeAllRanges(); s.addRange(r);
     return { found: true, d: desc(c), active: document.activeElement === c, hasFocus: document.hasFocus() };`
  )
  say('  composer focus: ' + JSON.stringify(focused))

  if (focused && focused.found) {
    await insertText(wc, 'syncpaws probe 12345')
    await sleep(1000)
    const after = await ev(
      wc,
      `${DESCRIBE}
       const c = document.querySelector('#main footer div[contenteditable="true"], footer div[contenteditable="true"]');
       const sends = Array.from(document.querySelectorAll('button, [role="button"], [data-icon]')).filter((el) => {
         const s = ((el.getAttribute('aria-label')||'') + ' ' + (el.getAttribute('data-icon')||'')).toLowerCase();
         return s.includes('send');
       }).slice(0, 8).map(desc);
       return { text: c ? c.textContent : null, sendButtonsNow: sends };`
    )
    say('  >>> CDP typed into composer: ' + JSON.stringify(after, null, 1))

    // Clear it — nothing gets sent from an exploration run.
    await ev(
      wc,
      `const c = document.querySelector('#main footer div[contenteditable="true"], footer div[contenteditable="true"]');
       if (c) { c.focus(); const r = document.createRange(); r.selectNodeContents(c);
                const s = getSelection(); s.removeAllRanges(); s.addRange(r); }
       return true;`
    )
    await key(wc, 'Backspace', 'Backspace', 8)
    await sleep(500)
    const left = await ev(
      wc,
      `const c = document.querySelector('#main footer div[contenteditable="true"], footer div[contenteditable="true"]');
       return c ? JSON.stringify(c.textContent) : null;`
    )
    say('  composer after clear: ' + left)
  }

  win.destroy()
}

async function instagram() {
  const win = makeWindow('persist:instagram')
  const wc = win.webContents
  await win.loadURL('https://www.instagram.com/direct/inbox/')
  await sleep(10000)

  // Resolve the thread for nomiherex00 through the inbox endpoint.
  const thread = await ev(
    wc,
    `const res = await fetch('/api/v1/direct_v2/inbox/?persistentBadging=true&limit=25&thread_message_limit=1', {
       headers: { 'X-IG-App-ID': '936619743392459', 'X-Requested-With': 'XMLHttpRequest' }, credentials: 'include' });
     const j = await res.json();
     const t = ((j.inbox||{}).threads||[]).find((th) => (th.users||[]).some((u) => u.username === 'nomiherex00'));
     return t ? { id: t.thread_id, title: t.thread_title } : null;`
  )
  say('thread: ' + JSON.stringify(thread))
  if (!thread || !thread.id) {
    say('no thread found')
    win.destroy()
    return
  }

  await win.loadURL(`https://www.instagram.com/direct/t/${thread.id}/`)
  await sleep (9000)
  say('url now: ' + wc.getURL())

  const composerInfo = await ev(
    wc,
    `${DESCRIBE}
     const cands = ['div[contenteditable="true"][role="textbox"]','div[aria-label="Message"]',
                    'textarea[placeholder="Message..."]','div[contenteditable="true"]','[aria-describedby]'];
     const found = {};
     for (const c of cands) { const el = document.querySelector(c); found[c] = el ? desc(el) : null; }
     return { candidates: found,
              allEditables: Array.from(document.querySelectorAll('[contenteditable="true"], textarea')).map(desc),
              sendish: Array.from(document.querySelectorAll('div[role="button"], button')).filter((el) => /send/i.test(el.textContent || '') || /send/i.test(el.getAttribute('aria-label')||'')).slice(0,6).map(desc) };`
  )
  say('  ' + JSON.stringify(composerInfo, null, 1))

  const focused = await ev(
    wc,
    `${DESCRIBE}
     const c = document.querySelector('div[contenteditable="true"][role="textbox"], div[aria-label="Message"], div[contenteditable="true"], textarea');
     if (!c) return { found: false };
     c.focus();
     if (c.isContentEditable) { const r = document.createRange(); r.selectNodeContents(c);
       const s = getSelection(); s.removeAllRanges(); s.addRange(r); }
     return { found: true, d: desc(c), editable: !!c.isContentEditable, active: document.activeElement === c, hasFocus: document.hasFocus() };`
  )
  say('  composer focus: ' + JSON.stringify(focused))

  if (focused && focused.found) {
    await insertText(wc, 'syncpaws probe 12345')
    await sleep(1200)
    const after = await ev(
      wc,
      `${DESCRIBE}
       const c = document.querySelector('div[contenteditable="true"][role="textbox"], div[aria-label="Message"], div[contenteditable="true"], textarea');
       const sendish = Array.from(document.querySelectorAll('div[role="button"], button')).filter((el) => /send/i.test(el.textContent||'')).slice(0,4).map(desc);
       return { text: c ? (c.isContentEditable ? c.textContent : c.value) : null, sendButtonsNow: sendish };`
    )
    say('  >>> CDP typed into IG composer: ' + JSON.stringify(after, null, 1))

    await ev(
      wc,
      `const c = document.querySelector('div[contenteditable="true"][role="textbox"], div[aria-label="Message"], div[contenteditable="true"], textarea');
       if (c) { c.focus(); if (c.isContentEditable) { const r = document.createRange(); r.selectNodeContents(c);
         const s = getSelection(); s.removeAllRanges(); s.addRange(r); } else { c.select(); } }
       return true;`
    )
    await key(wc, 'Backspace', 'Backspace', 8)
    await sleep(500)
    const left = await ev(
      wc,
      `const c = document.querySelector('div[contenteditable="true"][role="textbox"], div[aria-label="Message"], div[contenteditable="true"], textarea');
       return c ? JSON.stringify(c.isContentEditable ? c.textContent : c.value) : null;`
    )
    say('  composer after clear: ' + left)
  }

  win.destroy()
}

app.whenReady().then(async () => {
  try {
    if (WHICH === 'whatsapp') await whatsapp()
    else await instagram()
  } catch (err) {
    say('FATAL: ' + (err && err.stack ? err.stack : err))
  }
  fs.writeFileSync(path.join(__dirname, `send-${WHICH}.txt`), OUT.join('\n'))
  app.exit(0)
})
