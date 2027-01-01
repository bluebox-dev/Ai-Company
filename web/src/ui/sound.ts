// The sound of a teammate's computer, heard on the person's own device while they watch its screen.
export interface Listening { stop(): void }

/** Starts hearing the computer of `agentId`. Call it from a tap or click: browsers allow sound only then. */
export async function listen(agentId: string, onLost: () => void): Promise<Listening> {
  const ac = new AudioContext({ sampleRate: 24000, latencyHint: 'interactive' })
  void ac.resume()
  await ac.audioWorklet.addModule('/_platform/pc-sound.js')
  const node = new AudioWorkletNode(ac, 'pc-sound', { numberOfInputs: 0, outputChannelCount: [2] })
  node.connect(ac.destination)
  let stopped = false
  const ws = new WebSocket(`${location.origin.replace(/^http/u, 'ws')}/_platform/api/me/team/${agentId}/sound`)
  ws.binaryType = 'arraybuffer'
  ws.onmessage = (m) => node.port.postMessage(m.data, [m.data as ArrayBuffer])
  ws.onclose = () => { if (!stopped) onLost() }
  return { stop: () => { stopped = true; ws.close(); node.disconnect(); void ac.close() } }
}
