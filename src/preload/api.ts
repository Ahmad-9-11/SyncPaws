/**
 * Shared preload implementation for the SyncPaws bridges.
 *
 * Two tiny generic helpers do all the real work:
 *   - `invoke`    — a typed wrapper over `ipcRenderer.invoke`, so each call's
 *                   request and response types come straight from `InvokeContract`.
 *   - `subscribe` — a typed wrapper over `ipcRenderer.on` that returns an
 *                   `Unsubscribe`, so renderers can cleanly detach on unmount.
 *
 * `buildApi()` / `buildMascotApi()` then assemble the ergonomic, named-method
 * objects that the entry files hand to `contextBridge.exposeInMainWorld`. All
 * type-safety flows from `@shared/api` + `@shared/ipc-channels`; nothing here
 * invents a channel or a shape.
 */
import { ipcRenderer, type IpcRendererEvent } from 'electron'
import {
  Invoke,
  Events,
  type EventChannel,
  type EventPayload,
  type InvokeChannel,
  type InvokeRequest,
  type InvokeResponse,
  type Unsubscribe
} from '@shared/ipc-channels'
import type { MascotApi, SyncPawsApi } from '@shared/api'

/** Typed `ipcRenderer.invoke`: the request/response shapes come from the contract. */
function invoke<C extends InvokeChannel>(
  channel: C,
  request: InvokeRequest<C>
): Promise<InvokeResponse<C>> {
  return ipcRenderer.invoke(channel, request) as Promise<InvokeResponse<C>>
}

/** Typed `ipcRenderer.on` that hands back an unsubscribe for the exact channel. */
function subscribe<C extends EventChannel>(
  channel: C,
  callback: (payload: EventPayload<C>) => void
): Unsubscribe {
  const listener = (_event: IpcRendererEvent, payload: EventPayload<C>): void => callback(payload)
  ipcRenderer.on(channel, listener)
  return () => {
    ipcRenderer.removeListener(channel, listener)
  }
}

/** The full bridge for the popup + settings renderers (`window.syncpaws`). */
export function buildApi(): SyncPawsApi {
  return {
    // AI Workspace
    ai: {
      listConversations: () => invoke(Invoke.AiConversationsList, undefined),
      createConversation: (req) => invoke(Invoke.AiConversationsCreate, req ?? {}),
      getConversation: (conversationId) => invoke(Invoke.AiConversationsGet, { conversationId }),
      deleteConversation: (conversationId) => invoke(Invoke.AiConversationsDelete, { conversationId }),
      connectProvider: (req) => invoke(Invoke.AiProvidersConnect, req),
      disconnectProvider: (providerId) => invoke(Invoke.AiProvidersDisconnect, { providerId }),
      listProviders: () => invoke(Invoke.AiProvidersList, undefined),
      revealLogin: (providerId, options) =>
        invoke(Invoke.AiProvidersRevealLogin, { providerId, externalBrowser: options?.externalBrowser }),
      clearSessionData: (providerId) => invoke(Invoke.AiProvidersClearSessionData, { providerId }),
      checkUpdates: () => invoke(Invoke.AiProvidersCheckUpdates, undefined),
      applyUpdate: (providerId) => invoke(Invoke.AiProvidersApplyUpdate, { providerId }),
      getMemory: (conversationId) => invoke(Invoke.AiMemoryGet, { conversationId }),
      clearConversationMemory: (conversationId) => invoke(Invoke.AiMemoryClearConversation, { conversationId }),
      clearAllMemory: () => invoke(Invoke.AiMemoryClearAll, undefined),
      deleteMemoryEntry: (conversationId, category, entryId) =>
        invoke(Invoke.AiMemoryDeleteEntry, { conversationId, category, entryId }),
      sendMessage: (req) => invoke(Invoke.AiMessageSend, req),
      downloadFile: (req) => invoke(Invoke.AiFileDownload, req),
      onMessageStream: (cb) => subscribe(Events.AiMessageStream, cb),
      onMessageDone: (cb) => subscribe(Events.AiMessageDone, cb),
      onMessageError: (cb) => subscribe(Events.AiMessageError, cb),
      onProvidersChanged: (cb) => subscribe(Events.AiProvidersChanged, cb),
      onOpenAiWorkspace: (cb) => subscribe(Events.AiOpenWorkspace, cb)
    },

    // search & contacts
    search: (query) => invoke(Invoke.Search, { query }),
    recentContacts: (limit) => invoke(Invoke.RecentContacts, { limit }),
    listContacts: (req) => invoke(Invoke.ListContacts, req),
    getChatMessages: (req) => invoke(Invoke.GetChatMessages, req),
    sendTyping: (req) => invoke(Invoke.SendTyping, req),
    openChat: (req) => invoke(Invoke.OpenChat, req),
    sendClipboard: (targets, image) => invoke(Invoke.SendClipboard, { targets, image: image ?? undefined }),
    sendText: (targets, text) => invoke(Invoke.SendText, { targets, text }),
    sendVoiceNote: (targets, dataUrl, duration) => invoke(Invoke.SendVoiceNote, { targets, dataUrl, duration }),
    deleteMessage: (req) => invoke(Invoke.DeleteMessage, req),
    editMessage: (req) => invoke(Invoke.EditMessage, req),
    playVoiceNote: (req) => invoke(Invoke.PlayVoiceNote, req),
    getClipboardImage: () => invoke(Invoke.GetClipboardImage, undefined),
    pickMedia: () => invoke(Invoke.PickMedia, undefined),
    sendMedia: (targets, media) => invoke(Invoke.SendMedia, { targets, media }),

    // platform lifecycle
    getPlatformMeta: () => invoke(Invoke.PlatformMeta, undefined),
    getPlatformStatuses: () => invoke(Invoke.PlatformStatuses, undefined),
    connectPlatform: (platformId) => invoke(Invoke.ConnectPlatform, { platformId }),
    disconnectPlatform: (platformId) => invoke(Invoke.DisconnectPlatform, { platformId }),
    reconnectPlatform: (id) => invoke(Invoke.ReconnectPlatform, { platformId: id }),
    showPlatform: (id) => invoke(Invoke.ShowPlatform, { platformId: id }),
    clearPlatformSession: (id) => invoke(Invoke.ClearPlatformSession, { platformId: id }),

    // config & history
    getConfig: () => invoke(Invoke.GetConfig, undefined),
    setConfig: (patch) => invoke(Invoke.SetConfig, patch),
    getSendHistory: () => invoke(Invoke.GetSendHistory, undefined),
    clearSendHistory: () => invoke(Invoke.ClearSendHistory, undefined),

    // window control
    openPopup: () => invoke(Invoke.OpenPopup, undefined),
    openAiWorkspace: (providerId) => invoke(Invoke.OpenAiWorkspace, { providerId }),
    closePopup: () => invoke(Invoke.ClosePopup, undefined),
    resizePopup: (width, height) => invoke(Invoke.ResizePopup, { width, height }),
    movePopup(dx, dy) {
      return invoke(Invoke.MovePopup, { dx, dy })
    },
    openSettings: () => invoke(Invoke.OpenSettings, undefined),
    getResolvedTheme: () => invoke(Invoke.GetResolvedTheme, undefined),

    // mascot control
    mascotClicked: () => invoke(Invoke.MascotClicked, undefined),
    mascotSetIgnoreMouse: (ignore) => invoke(Invoke.MascotSetIgnoreMouse, { ignore }),

    // event subscriptions
    onClipboardArmed: (cb) => subscribe(Events.ClipboardArmed, cb),
    onPlatformStatus: (cb) => subscribe(Events.PlatformStatus, cb),
    onConfigChanged: (cb) => subscribe(Events.ConfigChanged, cb),
    onPopupShown: (cb) => subscribe(Events.PopupShown, cb),
    onSearchResultsLive: (cb) => subscribe(Events.SearchResultsLive, cb),
    onContactsChanged: (cb) => subscribe(Events.ContactsChanged, cb),
    onThemeChanged: (cb) => subscribe(Events.ThemeChanged, cb)
  }
}

/** The narrow bridge for the mascot renderer (`window.mascot`). */
export function buildMascotApi(): MascotApi {
  return {
    mascotClicked: () => invoke(Invoke.MascotClicked, undefined),
    mascotSetIgnoreMouse: (ignore) => invoke(Invoke.MascotSetIgnoreMouse, { ignore }),
    mascotMove: (dx, dy) => invoke(Invoke.MascotMove, { dx, dy }),
    mascotSavePosition: () => invoke(Invoke.MascotSavePosition, undefined),
    getResolvedTheme: () => invoke(Invoke.GetResolvedTheme, undefined),

    onMascotCursor: (cb) => subscribe(Events.MascotCursor, cb),
    onMascotArmed: (cb) => subscribe(Events.MascotArmed, cb),
    onMascotVisibility: (cb) => subscribe(Events.MascotVisibility, cb),
    onThemeChanged: (cb) => subscribe(Events.ThemeChanged, cb)
  }
}
