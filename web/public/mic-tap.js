// Hands each block of microphone sound to the page (web/src/user/mic.ts). Served from this site: the page's rules
// allow scripts only from here.
class Tap extends AudioWorkletProcessor { process(i) { const c = i[0] && i[0][0]; if (c) this.port.postMessage(c.slice(0)); return true } }
registerProcessor('tap', Tap)
