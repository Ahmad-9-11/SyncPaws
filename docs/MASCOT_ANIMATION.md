# Build Prompt: SyncPaws Animated Mascot Icon

Paste this into your AI coding assistant alongside the `Icon-Frames/` folder (containing: `normal.png`, `blink.png`, `look-left.png`, `look-right.png`, `look-up.png`, `look-down.png`, `angry.png`, and `tail.png` as an independent rotatable layer).

---

## Goal

Replace SyncPaws' static tray/floating icon with a ot the OS tray icon itself — build it as a small transparent, click-through-except-on-itself `BrowserWindow` (frameless, `alwaysOnTop: true`, `transparent: true`, sized ~64x64 to 96x96px) pinned to the bottom-right corner. Rendered with a lightweight canvas/CSS animation inside, not Lottie/video — this needs to be cheap to keep running 24/7.

---

## Assets provided

All in `Icon-Frames/`, transparent PNG, same canvas size/alignment so they can be swapped without jitter:

- `normal.png` — default resting face
- `blink.png` — eyes closed
- `look-left.png`, `look-right.png`, `look-up.png`, `look-down.png` — pupil/head direction states
- `angry.png` — spiky-fur alert state, used on click
- `tail.png` — **separate layer**, rendered underneath/behind the body, independently rotatable around its base anchor point (bottom-left of the tail asset, where it meets the body)

---

## Behavior spec

### 1. Idle loop (default state)
- Base frame: `normal.png`
- **Blink**: every 3–6 seconds (randomized interval, not a fixed metronome — feels robotic otherwise), swap to `blink.png` for ~120–150ms, then back to `normal.png`. Use a simple crossfade (opacity 0→1 over ~60ms) rather than a hard cut.
- **Tail sway**: continuous, independent of blinking. Gently rotate `tail.png` back and forth around its anchor point, e.g. -8° to +8°, on a slow easing loop (~2.5–3.5s per half-cycle, `ease-in-out` sine-like easing, not linear). Slight randomness in timing/amplitude per cycle so it doesn't look like a metronome.

### 2. Cursor tracking
- Poll global cursor position (Electron `screen.getCursorScreenPoint()`, on an interval — ~100–150ms is plenty, no need for per-frame polling, keep CPU near-zero).
- Compute the angle from the mascot's screen position to the cursor.
- Map that angle to a direction bucket and swap the face frame accordingly: cursor mostly left → `look-left.png`, right → `look-right.png`, above → `look-up.png`, below → `look-down.png`, cursor very close to the icon itself or roughly centered → `normal.png`.
- Add a **dead zone / hysteresis** so it doesn't flicker between frames when the cursor sits near a boundary — only switch direction once the cursor has crossed a threshold clearly past the current one (e.g. require ~15° of separation before switching back).
- Frame swap itself should crossfade (~100ms) rather than pop.
- Blinking still occurs on its own timer regardless of look direction — if a blink and a direction change land at the same moment, let blink take priority for its short duration, then resume showing the correct direction frame.
- Tail sway continues independently throughout — it should never freeze just because the face is tracking the cursor.

### 3. Click interaction
On click of the mascot:
1. Immediately swap to `angry.png` (no crossfade here — this should feel like a snap reaction, ~1 frame).
2. Play a quick "pounce" micro-animation: scale up slightly (e.g. 1.0 → 1.12) over ~80ms with an overshoot ease, then settle back to 1.0 over ~120ms (a tiny squash/stretch, not a bounce that moves it off its pinned corner).
3. Tail whips faster/wider for this one moment — briefly increase sway speed and amplitude for ~300ms then return to normal idle sway.
4. Hold `angry.png` for ~150–200ms total, then trigger the popup-open call (existing `openPopup()` / IPC call to show the search popup — hook into whatever SyncPaws already uses to open it).
5. Once the popup is open, the mascot returns to idle loop (`normal.png`, resume blink + tail sway + cursor tracking) — it does not stay angry while the popup is open, since that reads as a persistent negative state rather than a one-off reaction.
6. Debounce rapid clicks — ignore additional clicks while the click-animation sequence (steps 1–4) is still playing, so spam-clicking doesn't queue up multiple angry-pounces.

### 4. Hover (optional but nice)
- On mouse-enter (before click), a very subtle "ear perk" — a 2–3° tilt or 1.03x scale nudge over ~150ms — signals interactivity without being a full state change. Skip this if it adds meaningful complexity; it's a nice-to-have, not required.

---

## Implementation notes

- **Layering**: render as two stacked absolutely-positioned image elements inside the transparent window — tail layer behind, face/body layer in front — so the tail's rotation transform never affects or clips the face layer.
- **Performance**: this runs indefinitely in the background. Use CSS transforms/opacity only (GPU-accelerated), avoid re-layout, avoid polling faster than needed, pause the cursor-tracking interval entirely when the mascot window itself is hidden/minimized or the OS reports the screen is locked/idle.
- **Positioning**: pinned to bottom-right of the primary display with a fixed margin (respect the same corner used for the existing popup anchor so they feel like one coherent unit). Recompute position on display/resolution change (`screen.on('display-metrics-changed', ...)`).
- **Smoothness**: use CSS `transition`/`@keyframes` with proper easing curves (`cubic-bezier` for the pounce overshoot, e.g. `cubic-bezier(0.34, 1.56, 0.64, 1)` for a nice snap-back) rather than JS-driven per-frame style updates where possible — lets the compositor handle it cheaply.
- **State machine**: implement this as an explicit small state machine (`idle`, `tracking`, `clicked`, `blinking` as a sub-state that can layer on top of idle/tracking) rather than ad hoc boolean flags — this will need to be extended later (e.g. a "clipboard armed" glow state from the earlier feature list), so keep it clean and documented.
- Expose the mascot's click handler as the same trigger that currently opens the popup, so this is purely a visual layer on top of existing SyncPaws logic — it shouldn't duplicate or fork the popup-opening flow.

---

## Deliverable

A self-contained mascot component/module (e.g. `src/renderer/mascot/`) with:
- The state machine logic
- The cursor-tracking hook with debounced direction calculation
- The frame-swapping + crossfade rendering
- The independently-animated tail layer
- Clear comments explaining the timing constants (blink interval range, sway period, pounce easing) so they're easy to tune later without digging through logic
