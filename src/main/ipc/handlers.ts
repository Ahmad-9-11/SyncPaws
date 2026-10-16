/**
 * Registers every `ipcMain.handle` for the invoke channels, wired to the
 * controller. The generic `handle` helper ties each channel to its
 * `InvokeContract` request/response types, so a handler returning the wrong
 * shape — or a channel that doesn't exist — is a compile error. This is the
 * main-side mirror of the typed `SyncPawsApi` the preload bridges expose.
 */
import { ipcMain } from 'electron'
import {
  Invoke,
  type InvokeChannel,
  type InvokeRequest,
  type InvokeResponse
} from '@shared/ipc-channels'
import type { AppController } from '@main/app-controller'

function handle<C extends InvokeChannel>(
  channel: C,
  fn: (req: InvokeRequest<C>) => InvokeResponse<C> | Promise<InvokeResponse<C>>
): void {
  ipcMain.handle(channel, (_event, req) => fn(req as InvokeRequest<C>))
}

export function registerIpcHandlers(controller: AppController): void {
  // Search & contacts
  handle(Invoke.Search, (req) => controller.search(req.query))
  handle(Invoke.RecentContacts, (req) => controller.recentContacts(req.limit))
  handle(Invoke.ListContacts, (req) => controller.listContacts(req))
  handle(Invoke.GetChatMessages, (req) => controller.getChatMessages(req))
  handle(Invoke.SendTyping, (req) => controller.sendTyping(req))
  handle(Invoke.OpenChat, (req) => controller.openChat(req))
  handle(Invoke.SendClipboard, (req) => controller.sendClipboard(req))
  handle(Invoke.SendText, (req) => controller.sendText(req))
  handle(Invoke.SendVoiceNote, (req) => controller.sendVoiceNote(req))
  handle(Invoke.DeleteMessage, (req) => controller.deleteMessage(req))
  handle(Invoke.EditMessage, (req) => controller.editMessage(req))
  handle(Invoke.PlayVoiceNote, (req) => controller.playVoiceNote(req))
  handle(Invoke.GetClipboardImage, () => controller.getClipboardImage())
  handle(Invoke.PickMedia, () => controller.pickMedia())
  handle(Invoke.SendMedia, (req) => controller.sendMedia(req))

  // Platform lifecycle
  handle(Invoke.PlatformMeta, () => controller.platformMeta())
  handle(Invoke.PlatformStatuses, () => controller.platformStatuses())
  handle(Invoke.ConnectPlatform, (req) => controller.connectPlatform(req.platformId))
  handle(Invoke.DisconnectPlatform, (req) => controller.disconnectPlatform(req.platformId))
  handle(Invoke.ReconnectPlatform, (req) => controller.reconnectPlatform(req.platformId))
  handle(Invoke.ShowPlatform, (req) => controller.showPlatform(req.platformId))
  handle(Invoke.ClearPlatformSession, (req) => controller.clearPlatformSession(req.platformId))

  // Config & history
  handle(Invoke.GetConfig, () => controller.getConfig())
  handle(Invoke.SetConfig, (req) => controller.setConfig(req))
  handle(Invoke.GetSendHistory, () => controller.getSendHistory())
  handle(Invoke.ClearSendHistory, () => controller.clearSendHistory())

  // Window control
  handle(Invoke.OpenPopup, () => controller.openPopup())
  handle(Invoke.OpenAiWorkspace, (req) => controller.openPopupWithAi(req?.providerId))
  handle(Invoke.ClosePopup, () => controller.closePopup())
  handle(Invoke.ResizePopup, (req) => controller.resizePopup(req.width, req.height))
  handle(Invoke.MovePopup, (req) => controller.movePopup(req.dx, req.dy))
  handle(Invoke.OpenSettings, () => controller.openSettings())
  handle(Invoke.GetResolvedTheme, () => controller.resolvedTheme())

  // Mascot
  handle(Invoke.MascotClicked, () => controller.mascotClicked())
  handle(Invoke.MascotSetIgnoreMouse, (req) => controller.mascotSetIgnoreMouse(req.ignore))
  handle(Invoke.MascotMove, (req) => controller.mascotMove(req.dx, req.dy))
  handle(Invoke.MascotSavePosition, () => controller.mascotSavePosition())

  // The AI Workspace channels are deliberately NOT registered here. They close
  // over the conversation store, the credential vault and the provider registry
  // by value, and none of those exists yet — this runs before `start()` has even
  // finished. `AppController.initAiSubsystem()` registers them the moment it can
  // actually serve them.
}
