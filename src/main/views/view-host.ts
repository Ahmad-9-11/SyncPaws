/**
 * The platform view host.
 *
 * A thin, platform-specific layer over the generic {@link SurfaceHost}: it maps
 * `PlatformMeta` onto isolated web views so WhatsApp, Instagram and Telegram keep
 * entirely separate logged-in sessions, stored natively by Electron and never by
 * SyncPaws. The hidden-window management, z-order reveal and focus-independent
 * DevTools input all live in `views/browser-surface.ts`, shared with the AI
 * provider session host.
 *
 * Each view is exposed to its adapter as a {@link PlatformSurface}, keeping the
 * adapter decoupled from Electron's concrete view class. Platform pages load with
 * no Node access, sandboxed and context-isolated: SyncPaws only *drives their own
 * already-logged-in UI*, it never injects privileged code.
 */
import type { PlatformId, PlatformMeta } from '@shared/types'
import type { PlatformSurface } from '@main/platforms/base-platform'
import type { Logger } from '@main/logger'
import { SurfaceHost } from './browser-surface'

export { CHROME_USER_AGENT } from './browser-surface'

export class ViewHost {
  private readonly host: SurfaceHost<PlatformId>

  constructor(log: Logger) {
    this.host = new SurfaceHost<PlatformId>(log, {
      title: 'SyncPaws',
      label: '[view-host]'
    })
  }

  /** Get (creating if needed) the isolated view+surface for a platform. */
  ensureView(meta: PlatformMeta): PlatformSurface {
    return this.host.ensureSurface(meta.id, meta.sessionPartition)
  }

  /** Reveal one platform's view on-screen by raising it and showing the host. */
  reveal(id: PlatformId): void {
    this.host.reveal(id)
  }

  /** Hide the whole host window (background scraping keeps working). */
  hideHost(): void {
    this.host.hideHost()
  }

  /** Tear down a platform's view (e.g. when the user disables it). */
  destroyView(id: PlatformId): void {
    this.host.destroySurface(id)
  }

  /** Clear the OS session (cookies/storage) for a platform — a real logout. */
  async clearSession(meta: PlatformMeta): Promise<void> {
    await this.host.clearPartition(meta.sessionPartition)
  }

  dispose(): void {
    this.host.dispose()
  }
}
