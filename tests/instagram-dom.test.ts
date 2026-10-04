// @vitest-environment jsdom
/**
 * DOM-fixture tests for the Instagram Direct parsers.
 *
 * These exercise the EXACT functions that ship: in production they are
 * serialised with `Function.prototype.toString()` and injected into the live
 * Instagram page; here they run against jsdom `Document`s built from realistic
 * fixtures. Same code, same behaviour — so a green run means the shipped
 * scraping/merge logic is correct.
 *
 * The headline case (the bug the user hit): a friend they have NEVER DM'd is
 * absent from the inbox, yet must still be found — via Instagram's own New
 * message ("To:") picker search — and survive the merge with a usable chatId.
 */
import { describe, it, expect } from 'vitest'
import {
  collectInboxThreads,
  collectPickerResults,
  deriveChatId,
  mergeContactRows,
  parseInboxPayload,
  parseThreadIdPayload,
  parseThreadMessagesPayload,
  parseUserSearchPayload
} from '../src/main/platforms/instagram-dom'

/** Build an isolated Document from an HTML string (no shared global state). */
function parse(html: string): Document {
  return new DOMParser().parseFromString(html, 'text/html')
}

/** The Direct inbox as Instagram renders it: two threads the user has DM'd. */
const INBOX_HTML = `
  <div>
    <a href="/direct/t/111222333/">
      <img alt="alice_a's profile picture" src="https://cdn.example/alice.jpg" />
      <span dir="auto">Alice Anderson</span>
      <span dir="auto">You: see you tomorrow!</span>
    </a>
    <a href="/direct/t/444555666/">
      <img alt="bob_b's profile picture" src="https://cdn.example/bob.jpg" />
      <span dir="auto">Bob Brown</span>
      <span dir="auto">Bob: sounds good</span>
    </a>
  </div>
`

/**
 * The New message picker after typing "carol". Instagram's server-side search
 * returns Carol (never DM'd → not in the inbox) and also re-surfaces Alice
 * (an existing contact) — so the fixture also proves de-duplication.
 */
const PICKER_HTML = `
  <div role="dialog" aria-label="New message">
    <input name="queryBox" placeholder="Search..." value="carol" />
    <div role="button" tabindex="0">
      <img alt="carol_carter's profile picture" src="https://cdn.example/carol.jpg" />
      <span dir="auto">Carol Carter</span>
      <span dir="auto">carol_carter</span>
    </div>
    <div role="button" tabindex="0">
      <img alt="alice_a's profile picture" src="https://cdn.example/alice2.jpg" />
      <span dir="auto">Alice Anderson</span>
      <span dir="auto">alice_a</span>
    </div>
  </div>
`

describe('collectInboxThreads', () => {
  it('scrapes the loaded threads with their stable thread ids', () => {
    const rows = collectInboxThreads(parse(INBOX_HTML), 50)

    expect(rows.map((r) => r.name)).toEqual(['Alice Anderson', 'Bob Brown'])
    expect(rows.map((r) => r.threadId)).toEqual(['111222333', '444555666'])
    // Display name wins over the avatar's @handle alt; preview becomes subtitle.
    expect(rows[0].subtitle).toBe('You: see you tomorrow!')
    expect(rows[0].avatarUrl).toBe('https://cdn.example/alice.jpg')
  })

  it('never invents a friend who was never messaged', () => {
    const rows = collectInboxThreads(parse(INBOX_HTML), 50)
    const carolInInbox = rows.some(
      (r) => /carol/i.test(r.name) || /carol/i.test(r.subtitle) || /carol/i.test(r.username)
    )
    expect(carolInInbox).toBe(false)
  })

  it('de-dupes a thread that appears twice in the DOM', () => {
    const doc = parse(INBOX_HTML + INBOX_HTML)
    const rows = collectInboxThreads(doc, 50)
    expect(rows.map((r) => r.threadId)).toEqual(['111222333', '444555666'])
  })
})

describe('collectPickerResults', () => {
  it('reads @username, display name and avatar from server-search rows', () => {
    const rows = collectPickerResults(parse(PICKER_HTML), 20)
    const carol = rows.find((r) => r.username === 'carol_carter')

    expect(carol).toBeDefined()
    expect(carol!.name).toBe('Carol Carter')
    expect(carol!.subtitle).toBe('@carol_carter')
    expect(carol!.threadId).toBe('') // no existing thread yet
    expect(carol!.avatarUrl).toBe('https://cdn.example/carol.jpg')
  })

  it('finds the never-messaged friend that the inbox alone cannot', () => {
    const inbox = collectInboxThreads(parse(INBOX_HTML), 50)
    const picker = collectPickerResults(parse(PICKER_HTML), 20)

    expect(inbox.some((r) => r.username === 'carol_carter')).toBe(false)
    expect(picker.some((r) => r.username === 'carol_carter')).toBe(true)
  })
})

describe('mergeContactRows', () => {
  const inbox = collectInboxThreads(parse(INBOX_HTML), 50)
  const picker = collectPickerResults(parse(PICKER_HTML), 20)
  const merged = mergeContactRows(inbox, picker)

  it('appends the picker-only friend so search returns a match', () => {
    const carol = merged.find((r) => r.username === 'carol_carter')
    expect(carol).toBeDefined()
    expect(carol!.name).toBe('Carol Carter')
  })

  it('keeps the inbox row (with its thread id) over the picker duplicate', () => {
    const alices = merged.filter((r) => /alice/i.test(r.name))
    expect(alices).toHaveLength(1)
    expect(alices[0].threadId).toBe('111222333') // inbox wins → reopenable thread
  })

  it('preserves order: inbox first, newly-discovered picker rows after', () => {
    expect(merged.map((r) => r.name)).toEqual(['Alice Anderson', 'Bob Brown', 'Carol Carter'])
  })
})

describe('deriveChatId', () => {
  it('addresses an existing conversation by its thread id', () => {
    const [alice] = collectInboxThreads(parse(INBOX_HTML), 50)
    expect(deriveChatId(alice)).toBe('111222333')
  })

  it('addresses a picker-only friend by user:<handle> so the DM can be started', () => {
    const picker = collectPickerResults(parse(PICKER_HTML), 20)
    const carol = picker.find((r) => r.username === 'carol_carter')!
    expect(deriveChatId(carol)).toBe('user:carol_carter')
  })
})

/**
 * The JSON tier. These payloads mirror the real shapes of
 * `/api/v1/direct_v2/inbox/`, `/web/search/topsearch/` and
 * `.../threads/get_by_participants/` — trimmed to the fields the parsers read,
 * with Instagram's quirks kept intact: microsecond timestamps, numeric ids
 * arriving as numbers *or* strings, and the person nested under `.user`.
 */
const INBOX_JSON = {
  inbox: {
    threads: [
      {
        thread_id: '340282366841710300949128149819',
        thread_title: 'NOAMAN AYUB',
        read_state: 1,
        last_activity_at: 1756000000000000, // microseconds
        users: [
          {
            pk: 1234567890,
            username: 'nomiherex00',
            full_name: '几ㄖ卂爪卂几 卂ㄚㄩ乃',
            profile_pic_url: 'https://cdn.example/noaman.jpg'
          }
        ]
      },
      {
        thread_id: '340282366841710300949128149820',
        thread_title: 'Weekend plans',
        is_group: true,
        read_state: '0',
        last_activity_at: '1755000000000000',
        users: [{ pk: '11', username: 'alice_a' }, { pk: '22', username: 'bob_b' }]
      }
    ]
  }
}

describe('parseInboxPayload', () => {
  it('reads a DM with its handle, thread id, avatar and numeric user id', () => {
    const [dm] = parseInboxPayload(INBOX_JSON, 50)
    expect(dm.threadId).toBe('340282366841710300949128149819')
    expect(dm.username).toBe('nomiherex00')
    expect(dm.name).toBe('几ㄖ卂爪卂几 卂ㄚㄩ乃') // the styled name Instagram really shows
    expect(dm.subtitle).toBe('@nomiherex00')
    expect(dm.userId).toBe('1234567890')
    expect(dm.avatarUrl).toBe('https://cdn.example/noaman.jpg')
  })

  it('converts microsecond timestamps to epoch ms', () => {
    const [dm] = parseInboxPayload(INBOX_JSON, 50)
    expect(dm.lastActivityAt).toBe(1756000000000)
  })

  it('flags an unread thread and leaves a read one alone', () => {
    const [dm, group] = parseInboxPayload(INBOX_JSON, 50)
    expect(dm.unread).toBe(true)
    expect(group.unread).toBe(false)
  })

  it('keeps a group thread under its own title, listing its members', () => {
    const [, group] = parseInboxPayload(INBOX_JSON, 50)
    expect(group.name).toBe('Weekend plans')
    expect(group.subtitle).toBe('alice_a, bob_b')
    expect(group.username).toBe('')
    expect(group.userId).toBeUndefined()
  })

  it('honours the limit and never returns fewer than one row for limit 0', () => {
    expect(parseInboxPayload(INBOX_JSON, 1)).toHaveLength(1)
    expect(parseInboxPayload(INBOX_JSON, 0)).toHaveLength(1)
  })

  it('returns nothing — rather than throwing — for junk payloads', () => {
    expect(parseInboxPayload(undefined, 10)).toEqual([])
    expect(parseInboxPayload({}, 10)).toEqual([])
    expect(parseInboxPayload({ inbox: { threads: 'nope' } }, 10)).toEqual([])
    expect(parseInboxPayload({ inbox: { threads: [{ users: [] }] } }, 10)).toEqual([])
  })
})

describe('parseUserSearchPayload', () => {
  /** topsearch: entries wrapped in `.user`, ranked by Instagram itself. */
  const TOPSEARCH = {
    users: [
      {
        position: 0,
        user: {
          pk: '1234567890',
          username: 'nomiherex00',
          full_name: '几ㄖ卂爪卂几 卂ㄚㄩ乃',
          profile_pic_url: 'https://cdn.example/noaman.jpg'
        }
      },
      { user: { pk: 2, username: 'nomiherex01', full_name: '' } },
      { user: { pk: 3, username: 'NOMIHEREX00' } } // same handle, different case
    ]
  }

  it('finds the never-DMd friend by their @username', () => {
    const rows = parseUserSearchPayload(TOPSEARCH, 20)
    const friend = rows.find((r) => r.username === 'nomiherex00')
    expect(friend).toBeDefined()
    expect(friend!.userId).toBe('1234567890')
    expect(friend!.name).toBe('几ㄖ卂爪卂几 卂ㄚㄩ乃')
    expect(friend!.subtitle).toBe('@nomiherex00')
  })

  it('has no thread id — the DM does not exist yet — so chatId addresses the user', () => {
    const friend = parseUserSearchPayload(TOPSEARCH, 20)[0]
    expect(friend.threadId).toBe('')
    expect(deriveChatId(friend)).toBe('user:nomiherex00')
  })

  it('falls back to the handle when the account has no full name', () => {
    const rows = parseUserSearchPayload(TOPSEARCH, 20)
    expect(rows.find((r) => r.username === 'nomiherex01')!.name).toBe('nomiherex01')
  })

  it('de-dupes case-variant handles', () => {
    const handles = parseUserSearchPayload(TOPSEARCH, 20).map((r) => r.username)
    expect(handles).toEqual(['nomiherex00', 'nomiherex01'])
  })

  it('accepts flat user objects too (endpoints that do not nest)', () => {
    const rows = parseUserSearchPayload({ users: [{ pk: 9, username: 'flat_one' }] }, 5)
    expect(rows.map((r) => r.username)).toEqual(['flat_one'])
  })

  it('returns nothing for junk payloads', () => {
    expect(parseUserSearchPayload(null, 5)).toEqual([])
    expect(parseUserSearchPayload({ users: {} }, 5)).toEqual([])
    expect(parseUserSearchPayload({ users: [{ user: {} }] }, 5)).toEqual([])
  })
})

describe('parseThreadIdPayload', () => {
  it('reads the nested thread id returned by get_by_participants', () => {
    expect(parseThreadIdPayload({ thread: { thread_id: '9988' } })).toBe('9988')
  })

  it('reads a top-level thread id, and numbers as strings', () => {
    expect(parseThreadIdPayload({ thread_id: 7766 })).toBe('7766')
  })

  it('returns an empty string when there is no thread to open', () => {
    expect(parseThreadIdPayload({})).toBe('')
    expect(parseThreadIdPayload(undefined)).toBe('')
    expect(parseThreadIdPayload({ thread: null })).toBe('')
  })
})

describe('parseThreadMessagesPayload', () => {
  const PAYLOAD = {
    thread: {
      items: [
        {
          item_id: 'item-2',
          user_id: '123',
          timestamp: 1600000002000000,
          item_type: 'text',
          text: 'Sounds great!'
        },
        {
          item_id: 'item-1',
          user_id: '456',
          timestamp: 1600000001000000,
          item_type: 'text',
          text: 'Hey are you free?'
        }
      ]
    }
  }

  it('parses messages into chronological order with correct isOutgoing flag', () => {
    const msgs = parseThreadMessagesPayload(PAYLOAD, '123')
    expect(msgs).toHaveLength(2)
    // First message chronologically should be item-1 (oldest)
    expect(msgs[0].id).toBe('item-1')
    expect(msgs[0].text).toBe('Hey are you free?')
    expect(msgs[0].isOutgoing).toBe(false)

    // Second message is item-2 sent by user 123 (my user id)
    expect(msgs[1].id).toBe('item-2')
    expect(msgs[1].text).toBe('Sounds great!')
    expect(msgs[1].isOutgoing).toBe(true)
  })

  it('converts media, like and voice item types into readable placeholders', () => {
    const mediaPayload = {
      thread: {
        items: [
          { item_id: 'like-1', user_id: '456', item_type: 'like' },
          { item_id: 'photo-1', user_id: '123', item_type: 'media' }
        ]
      }
    }
    const msgs = parseThreadMessagesPayload(mediaPayload, '123')
    expect(msgs.find((m) => m.id === 'like-1')!.text).toBe('❤️')
    expect(msgs.find((m) => m.id === 'photo-1')!.text).toBe('📷 [Photo]')
  })

  it('gives a voice note its audio, length and waveform, so it can actually be played', () => {
    const voicePayload = {
      thread: {
        items: [
          {
            item_id: 'voice-1',
            user_id: '456',
            timestamp: 1600000003000000,
            item_type: 'voice_media',
            voice_media: {
              media: {
                audio: {
                  audio_src: 'https://scontent.cdninstagram.com/v/t69/voice.mp4',
                  duration: 7400,
                  waveform_data: [0, 25, 100, 50]
                }
              }
            }
          }
        ]
      }
    }
    const [msg] = parseThreadMessagesPayload(voicePayload, '123')
    expect(msg.type).toBe('voice')
    // Without this the bubble is a waveform with nothing behind it: the popup
    // has nowhere to get the audio from, so the play button can only ever fail.
    expect(msg.mediaUrl).toBe('https://scontent.cdninstagram.com/v/t69/voice.mp4')
    expect(msg.audioDuration).toBe('0:07')
    // Normalised to the 0..1 the renderer scales by, and floored so a silent bar
    // still draws something — the raw range Instagram uses is not documented.
    expect(msg.audioWaveform).toEqual([0.08, 0.25, 1, 0.5])
  })

  it('still reads a duration when the voice payload nests it differently', () => {
    const flatDuration = {
      thread: {
        items: [
          {
            item_id: 'voice-2',
            user_id: '123',
            item_type: 'voice_media',
            // The older shape: the length sits on `voice_media` itself rather than
            // under `media.audio` where current payloads keep it.
            voice_media: { duration: 63000 }
          }
        ]
      }
    }
    const [msg] = parseThreadMessagesPayload(flatDuration, '123')
    expect(msg.audioDuration).toBe('1:03')
    // No audio URL in the payload — reported honestly as absent rather than
    // as an empty string the player would try to load.
    expect(msg.mediaUrl).toBeUndefined()
  })
})

