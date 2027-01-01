declare module '@novnc/novnc' {
  export default class RFB extends EventTarget {
    constructor(target: HTMLElement, url: string | WebSocket, options?: { shared?: boolean; wsProtocols?: string[] })
    viewOnly: boolean; scaleViewport: boolean; resizeSession: boolean; focusOnClick: boolean; background: string; showDotCursor: boolean; qualityLevel: number; compressionLevel: number
    disconnect(): void; focus(): void; blur(): void; clipboardPasteFrom(text: string): void; sendKey(keysym: number, code: string | null, down?: boolean): void
  }
}
