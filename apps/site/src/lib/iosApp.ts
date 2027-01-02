// The site's side of the iPhone app, which shows this site in a web view
// (ADR 0003). The app's side is apps/ios/WellnessSync/Web/WebBridge.swift, so
// the names here and there change together.

type AppMessage = 'open-health' | 'health-disconnected'

type AppWindow = Window & {
  webkit?: {
    messageHandlers?: { wellness?: { postMessage: (message: AppMessage) => void } }
  }
}

export const HEALTH_SYNCED = 'wellness:health-synced'

const appHandler = () => (window as AppWindow).webkit?.messageHandlers?.wellness

/** Browser only: the server can't tell, so call it after mount. */
export const isIosApp = () => Boolean(appHandler())

/** Does nothing in an ordinary browser. */
export const tellIosApp = (message: AppMessage) => appHandler()?.postMessage(message)

/** Runs `listener` after each sync the app finishes. Returns the unsubscribe. */
export const onHealthSynced = (listener: () => void) => {
  window.addEventListener(HEALTH_SYNCED, listener)
  return () => window.removeEventListener(HEALTH_SYNCED, listener)
}
