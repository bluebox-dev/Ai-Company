/** Addresses of running teammate computers on the user network, for the web gate. */
const computers = new Map<string, { agentId: string; userId: string }>()
export const computerAt = (ip: string) => computers.get(ip)
export const rememberComputer = (ip: string, c: { agentId: string; userId: string }) => { computers.set(ip, c) }
export const forgetComputer = (agentId: string) => { for (const [ip, c] of computers) if (c.agentId === agentId) computers.delete(ip) }
/** Docker hands an address out again after a container stops: a workspace must never inherit a computer's site policy. */
export const claimAddress = (ip: string) => { computers.delete(ip) }
