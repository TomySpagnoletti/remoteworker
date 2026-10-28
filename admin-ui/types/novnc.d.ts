declare module "@novnc/novnc" {
  export type RFBCredentials = { username?: string; password?: string; target?: string }

  export default class RFB extends EventTarget {
    constructor(target: HTMLElement, urlOrChannel: string | WebSocket, options?: { shared?: boolean; credentials?: RFBCredentials; wsProtocols?: string[] })
    scaleViewport: boolean
    resizeSession: boolean
    clipViewport: boolean
    focusOnClick: boolean
    background: string
    disconnect(): void
    focus(): void
  }
}
