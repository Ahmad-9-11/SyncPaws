/**
 * Structural explorer — dumps the ACTUAL shape of WhatsApp/Instagram DOM so the
 * adapter selector tables can be rewritten from ground truth instead of guesses.
 *
 *   npx electron scripts/explore-dom.cjs whatsapp --user-data-dir=<real dir>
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

/** Compact description of an element: tag + the attributes that make good selectors. */
const DESCRIBE = `
  const desc = (el) => {
    if (!el) return 'null';
    const attrs = ['id','role','aria-label','aria-placeholder','placeholder','title','type','data-tab',
                   'data-testid','data-icon','contenteditable','name','href','dir'];
    let s = el.tagName.toLowerCase();
    for (const a of attrs) {
      const v = el.getAttribute && el.getAttribute(a);
      if (v !== null && v !== undefined && v !== '') s += '[' + a + '=' + JSON.stringify(v.slice(0,50)) + ']';
    }
    const cls = (el.className && typeof el.className === 'string') ? el.className.trim().split(/\\s+/).slice(0,3).join('.') : '';
    if (cls) s += '{.' + cls + '}';
    return s;
  };
  const path = (el, upto) => {
    const parts = [];
    let n = el;
    for (let i = 0; n && i < (upto || 4); i++) { parts.unshift(desc(n)); n = n.parentElement; }
    return parts.join(' > ');
  };
`

function attachCdp(wc) {
  try {
    if (!wc.debugger.isAttached()) wc.debugger.attach('1.3')
    return true
  } catch (err) {
    say('  cdp attach failed: ' + err.message)
    return false
  }
}

async function cdpText(wc, text) {
  await wc.debugger.sendCommand('Input.insertText', { text })
}

async function cdpKey(wc, key, code, vk) {
  for (const type of ['keyDown', 'keyUp']) {
    await wc.debugger.sendCommand('Input.dispatchKeyEvent', {
      type,
      key,
      code,
      windowsVirtualKeyCode: vk,
      nativeVirtualKeyCode: vk
    })
  }
}

async function whatsapp() {
  const win = makeWindow('persist:whatsapp')
  const wc = win.webContents
  await win.loadURL('https://web.whatsapp.com/')

  // How long does the chat list actually take to appear? This sets the login budget.
  const t0 = Date.now()
  let appeared = -1
  for (let i = 0; i < 60; i++) {
    const has = await ev(wc, `return !!document.querySelector('#pane-side')`)
    if (has === true) {
      appeared = Date.now() - t0
      break
    }
    await sleep(1000)
  }
  say(`#pane-side appeared after ${appeared} ms`)
  await sleep(3000)

  say('')
  say('=== every <input> / <textarea> / contenteditable / role=textbox on the page ===')
  const fields = await ev(
    wc,
    `${DESCRIBE}
     const els = Array.from(document.querySelectorAll('input, textarea, [contenteditable="true"], [role="textbox"], [contenteditable=""]'));
     return els.map((el) => ({ d: desc(el), p: path(el, 3), visible: !!(el.offsetParent || el.getClientRects().length) }));`
  )
  if (Array.isArray(fields)) {
    for (const f of fields) say(`  ${f.visible ? 'VISIBLE' : 'hidden '} ${f.d}\n            in: ${f.p}`)
  } else say('  ' + JSON.stringify(fields))

  say('')
  say('=== search entry points (buttons/labels containing "search") ===')
  const searchish = await ev(
    wc,
    `${DESCRIBE}
     const all = Array.from(document.querySelectorAll('button, [role="button"], [aria-label], [data-icon]'));
     return all.filter((el) => {
       const s = ((el.getAttribute('aria-label')||'') + ' ' + (el.getAttribute('data-icon')||'') + ' ' + (el.getAttribute('title')||'')).toLowerCase();
       return s.includes('search') || s.includes('new chat');
     }).slice(0, 12).map(desc);`
  )
  if (Array.isArray(searchish)) for (const s of searchish) say('  ' + s)
  else say('  ' + JSON.stringify(searchish))

  say('')
  say('=== first 3 chat rows: full structure ===')
  const rows = await ev(
    wc,
    `${DESCRIBE}
     const rows = Array.from(document.querySelectorAll('#pane-side div[role="row"]')).slice(0, 3);
     return rows.map((r) => ({
       self: desc(r),
       titleSpans: Array.from(r.querySelectorAll('span[title]')).map((s) => ({ d: desc(s), title: s.getAttribute('title'), text: s.textContent.trim().slice(0,40) })),
       allSpans: Array.from(r.querySelectorAll('span')).slice(0,10).map((s) => ({ d: desc(s), text: s.textContent.trim().slice(0,40) })),
       imgs: Array.from(r.querySelectorAll('img')).map((i) => (i.src||'').slice(0, 60)),
       clickable: Array.from(r.querySelectorAll('[role="listitem"], [role="gridcell"], div[tabindex]')).slice(0,4).map(desc),
       innerText: r.innerText.replace(/\\n/g, ' | ').slice(0, 140)
     }));`
  )
  if (Array.isArray(rows)) {
    for (const r of rows) {
      say('  ROW ' + r.self)
      say('    innerText: ' + r.innerText)
      say('    span[title]: ' + JSON.stringify(r.titleSpans))
      say('    imgs: ' + JSON.stringify(r.imgs))
      say('    clickable: ' + JSON.stringify(r.clickable))
      say('    spans: ' + JSON.stringify(r.allSpans))
      say('')
    }
  } else say('  ' + JSON.stringify(rows).slice(0, 600))

  say('')
  say('=== how many chats are in the DOM, and can we scroll to load more? ===')
  const scroll = await ev(
    wc,
    `const pane = document.querySelector('#pane-side');
     const before = document.querySelectorAll('#pane-side div[role="row"]').length;
     const scroller = pane.querySelector('[style*="overflow"]') || pane;
     const names = () => Array.from(document.querySelectorAll('#pane-side div[role="row"] span[title]')).map((s) => s.getAttribute('title'));
     const first = names();
     pane.scrollTop = 100000;
     await new Promise((r) => setTimeout(r, 1200));
     const after = document.querySelectorAll('#pane-side div[role="row"]').length;
     const second = names();
     pane.scrollTop = 0;
     await new Promise((r) => setTimeout(r, 600));
     return { before, after, scrollHeight: pane.scrollHeight, clientHeight: pane.clientHeight,
              firstBatch: first.slice(0,3), afterBatch: second.slice(-3), unionSize: new Set([...first, ...second]).size };`
  )
  say('  ' + JSON.stringify(scroll, null, 1))

  // Now: find the search field, type "Basitt" into it with CDP, see what happens.
  say('')
  say('=== CDP typing test + live search for "Basitt" ===')
  attachCdp(wc)

  const target = await ev(
    wc,
    `${DESCRIBE}
     // Try clicking the search button / focusing the field first.
     const btn = document.querySelector('button[aria-label*="Search" i], [role="button"][aria-label*="Search" i], [data-icon="search"]');
     if (btn) { (btn.closest('button') || btn).click(); await new Promise((r) => setTimeout(r, 600)); }
     const field = document.querySelector('div[contenteditable="true"], input[type="text"], [role="textbox"]');
     if (!field) return { found: false, clicked: !!btn };
     field.focus();
     return { found: true, clicked: !!btn, d: desc(field), p: path(field, 4), editable: !!field.isContentEditable,
              activeMatches: document.activeElement === field, hasFocus: document.hasFocus() };`
  )
  say('  target: ' + JSON.stringify(target, null, 1))

  if (target && target.found) {
    await cdpText(wc, 'Basitt')
    await sleep(2500)
    const result = await ev(
      wc,
      `${DESCRIBE}
       const field = document.querySelector('div[contenteditable="true"], input[type="text"], [role="textbox"]');
       const fieldValue = field ? (field.isContentEditable ? field.textContent : field.value) : null;
       const rows = Array.from(document.querySelectorAll('#pane-side div[role="row"]'));
       return {
         fieldValue,
         rowCount: rows.length,
         rows: rows.slice(0, 10).map((r) => {
           const t = r.querySelector('span[title]');
           return { title: t ? t.getAttribute('title') : null, text: r.innerText.replace(/\\n/g, ' | ').slice(0, 90) };
         })
       };`
    )
    say('  after typing: ' + JSON.stringify(result, null, 1))

    // Open the top hit and dump the composer, so sendText can be fixed too.
    say('')
    say('=== open top hit, dump composer ===')
    const opened = await ev(
      wc,
      `${DESCRIBE}
       const row = document.querySelector('#pane-side div[role="row"]');
       if (!row) return { ok: false };
       const clickTarget = row.querySelector('[role="listitem"]') || row.firstElementChild || row;
       clickTarget.click();
       await new Promise((r) => setTimeout(r, 2500));
       const header = document.querySelector('header span[title], #main header span[title]');
       return { ok: true, openedChat: header ? header.getAttribute('title') : null,
                fields: Array.from(document.querySelectorAll('#main [contenteditable="true"], footer [contenteditable="true"], [role="textbox"]')).map((el) => ({ d: desc(el), p: path(el, 4) })),
                sendIcons: Array.from(document.querySelectorAll('[data-icon], button[aria-label]')).filter((el) => {
                  const s = ((el.getAttribute('data-icon')||'') + ' ' + (el.getAttribute('aria-label')||'')).toLowerCase();
                  return s.includes('send') || s.includes('wds-ic-send');
                }).slice(0,6).map(desc) };`
    )
    say('  ' + JSON.stringify(opened, null, 2))

    // Does CDP typing work in the COMPOSER (the thing that actually sends)?
    if (opened && opened.ok) {
      const focused = await ev(
        wc,
        `${DESCRIBE}
         const c = document.querySelector('#main footer [contenteditable="true"], footer [contenteditable="true"], #main [contenteditable="true"]');
         if (!c) return { found: false };
         c.focus();
         const r = document.createRange(); r.selectNodeContents(c);
         const s = getSelection(); s.removeAllRanges(); s.addRange(r);
         return { found: true, d: desc(c), active: document.activeElement === c };`
      )
      say('  composer focus: ' + JSON.stringify(focused))
      if (focused && focused.found) {
        await cdpText(wc, 'syncpaws-probe')
        await sleep(800)
        const typed = await ev(
          wc,
          `const c = document.querySelector('#main footer [contenteditable="true"], footer [contenteditable="true"], #main [contenteditable="true"]');
           const val = c ? c.textContent : null;
           // Clear it again — we are NOT sending anything.
           if (c) {
             c.focus();
             const r = document.createRange(); r.selectNodeContents(c);
             const s = getSelection(); s.removeAllRanges(); s.addRange(r);
             document.execCommand('delete');
             c.dispatchEvent(new InputEvent('input', { bubbles: true }));
           }
           return { composerValue: val };`
        )
        say('  >>> CDP typing into composer: ' + JSON.stringify(typed))
        // Belt and braces: select-all + backspace via CDP to guarantee it is empty.
        await cdpKey(wc, 'Backspace', 'Backspace', 8)
        await sleep(300)
        const leftover = await ev(
          wc,
          `const c = document.querySelector('#main footer [contenteditable="true"], footer [contenteditable="true"]');
           return c ? c.textContent : null;`
        )
        say('  composer left as: ' + JSON.stringify(leftover))
      }
    }
  }

  win.destroy()
}

async function instagram() {
  const win = makeWindow('persist:instagram')
  const wc = win.webContents
  await win.loadURL('https://www.instagram.com/direct/inbox/')
  await sleep(12000)
  say('url: ' + wc.getURL())

  say('')
  say('=== inbox thread rows: structure ===')
  const rows = await ev(
    wc,
    `${DESCRIBE}
     const links = Array.from(document.querySelectorAll('a[href^="/direct/t/"]')).slice(0, 8);
     return links.map((a) => {
       const box = a.closest('div[role="listitem"]') || a.parentElement;
       return { href: a.getAttribute('href'), self: desc(a),
                spans: Array.from(box.querySelectorAll('span')).slice(0,6).map((s) => s.textContent.trim().slice(0,40)).filter(Boolean),
                img: (box.querySelector('img') || {}).src ? (box.querySelector('img').src||'').slice(0,50) : null,
                innerText: box.innerText.replace(/\\n/g,' | ').slice(0,110) };
     });`
  )
  if (Array.isArray(rows)) for (const r of rows) say('  ' + JSON.stringify(r))
  else say('  ' + JSON.stringify(rows).slice(0, 500))

  say('')
  say('=== topsearch API (name + handle) ===')
  for (const q of ['nomiherex00', 'sweatheard', 'basitt']) {
    const api = await ev(
      wc,
      `try {
         const res = await fetch('/web/search/topsearch/?context=blended&query=' + encodeURIComponent(${JSON.stringify(q)}) + '&rank_token=0.1', {
           headers: { 'X-IG-App-ID': '936619743392459', 'X-Requested-With': 'XMLHttpRequest' }, credentials: 'include' });
         if (!res.ok) return { status: res.status, body: (await res.text()).slice(0,150) };
         const j = await res.json();
         return { n: (j.users||[]).length, users: (j.users||[]).slice(0,4).map((u) => ({
           username: u.user.username, full_name: u.user.full_name, pk: String(u.user.pk),
           pic: (u.user.profile_pic_url||'').slice(0,40) })) };
       } catch (e) { return { error: String(e) } }`
    )
    say(`  "${q}" -> ` + JSON.stringify(api))
  }

  say('')
  say('=== inbox API (threads with usernames) ===')
  const inbox = await ev(
    wc,
    `try {
       const res = await fetch('/api/v1/direct_v2/inbox/?persistentBadging=true&limit=20&thread_message_limit=1', {
         headers: { 'X-IG-App-ID': '936619743392459', 'X-Requested-With': 'XMLHttpRequest' }, credentials: 'include' });
       if (!res.ok) return { status: res.status, body: (await res.text()).slice(0,200) };
       const j = await res.json();
       const threads = ((j.inbox||{}).threads)||[];
       return { n: threads.length, threads: threads.slice(0,10).map((t) => ({
         id: t.thread_id, title: t.thread_title,
         users: (t.users||[]).map((u) => u.username + '/' + (u.full_name||'')),
         ts: t.last_activity_at, unread: t.read_state })) };
     } catch (e) { return { error: String(e) } }`
  )
  say('  ' + JSON.stringify(inbox, null, 1))

  say('')
  say('=== new-message picker: structure ===')
  const picker = await ev(
    wc,
    `${DESCRIBE}
     const trigger = document.querySelector('svg[aria-label="New message"], svg[aria-label="New Message"], div[role="button"][aria-label*="New message" i]');
     if (!trigger) return { found: false, labels: Array.from(document.querySelectorAll('svg[aria-label]')).slice(0,20).map((s) => s.getAttribute('aria-label')) };
     (trigger.closest('div[role="button"]') || trigger.closest('button') || trigger).click();
     await new Promise((r) => setTimeout(r, 1800));
     const inputs = Array.from(document.querySelectorAll('input, [contenteditable="true"]')).map((el) => ({ d: desc(el), p: path(el, 3) }));
     return { found: true, inputs, dialog: desc(document.querySelector('div[role="dialog"]')) };`
  )
  say('  ' + JSON.stringify(picker, null, 1))

  win.destroy()
}

app.whenReady().then(async () => {
  try {
    if (WHICH === 'whatsapp') await whatsapp()
    else if (WHICH === 'instagram') await instagram()
  } catch (err) {
    say('FATAL: ' + (err && err.stack ? err.stack : err))
  }
  fs.writeFileSync(path.join(__dirname, `explore-${WHICH}.txt`), OUT.join('\n'))
  app.exit(0)
})
