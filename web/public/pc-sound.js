// Plays the sound of a teammate's computer (web/src/ui/sound.ts): 16-bit stereo blocks come in as they are played
// there; a short store evens out the line. Served from this site: the page's rules allow scripts only from here.
class Play extends AudioWorkletProcessor {
  constructor() {
    super()
    this.l = new Float32Array(1 << 16); this.r = new Float32Array(1 << 16); this.w = 0; this.rd = 0; this.on = false
    this.port.onmessage = (m) => {
      const s = new Int16Array(m.data), M = this.l.length - 1
      for (let i = 0; i + 1 < s.length; i += 2) { this.l[this.w & M] = s[i] / 32768; this.r[this.w & M] = s[i + 1] / 32768; this.w++ }
      // Too far behind (the line was slow): skip ahead, keeping a fifth of a second.
      if (this.w - this.rd > sampleRate * 0.8) this.rd = this.w - Math.round(sampleRate * 0.2)
    }
  }
  process(_, out) {
    const [a, b] = out[0], M = this.l.length - 1, have = this.w - this.rd
    // Waits for a little sound before playing, and again after running dry, so that it does not stutter.
    if (!this.on && have >= sampleRate * 0.15) this.on = true
    if (!this.on || have < a.length) { this.on = false; a.fill(0); if (b) b.fill(0); return true }
    for (let i = 0; i < a.length; i++) { a[i] = this.l[this.rd & M]; if (b) b[i] = this.r[this.rd & M]; this.rd++ }
    return true
  }
}
registerProcessor('pc-sound', Play)
