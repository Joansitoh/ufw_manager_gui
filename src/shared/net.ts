/** Address maths shared by both processes (the interface has no access to node:net). */
export interface Cidr {
  v6: boolean
  value: bigint
  bits: number
}

function parseV4(text: string): bigint | null {
  const parts = text.split('.')
  if (parts.length !== 4) return null
  let value = 0n
  for (const part of parts) {
    if (!/^(0|[1-9]\d{0,2})$/.test(part) || Number(part) > 255) return null
    value = (value << 8n) | BigInt(part)
  }
  return value
}

function parseV6(text: string): bigint | null {
  if (!/^[0-9a-f:.]+$/i.test(text)) return null
  const tail = text.slice(text.lastIndexOf(':') + 1)
  if (tail.includes('.')) {
    const v4 = parseV4(tail)
    if (v4 === null) return null
    const words = `${(v4 >> 16n).toString(16)}:${(v4 & 0xffffn).toString(16)}`
    text = text.slice(0, -tail.length) + words
  }
  const halves = text.split('::')
  if (halves.length > 2) return null
  const [head, rest] = halves.map((half) => (half ? half.split(':') : []))
  const groups = head ?? []
  if (rest) {
    const missing = 8 - groups.length - rest.length
    if (missing < 1) return null
    groups.push(...Array<string>(missing).fill('0'), ...rest)
  }
  if (groups.length !== 8 || groups.some((group) => !/^[0-9a-f]{1,4}$/i.test(group))) return null
  return groups.reduce((value, group) => (value << 16n) | BigInt(`0x${group}`), 0n)
}

export function parseCidr(text: string): Cidr | null {
  const [address = '', prefix, extra] = text.split('/')
  if (extra !== undefined) return null
  const v6 = address.includes(':')
  const value = v6 ? parseV6(address) : parseV4(address)
  if (value === null) return null
  const width = v6 ? 128 : 32
  let bits = width
  if (prefix !== undefined) {
    if (/^\d{1,3}$/.test(prefix)) bits = Number(prefix)
    else {
      // UFW also takes and stores dotted netmasks such as 10.0.0.0/255.255.0.0
      const mask = v6 ? null : parseV4(prefix)
      if (mask === null) return null
      const text = mask.toString(2).padStart(32, '0')
      if (!/^1*0*$/.test(text)) return null
      bits = text.lastIndexOf('1') + 1
    }
  }
  return bits > width ? null : { v6, value, bits }
}

export function contains(network: Cidr, address: Cidr): boolean {
  if (network.v6 !== address.v6 || address.bits < network.bits) return false
  const shift = BigInt((network.v6 ? 128 : 32) - network.bits)
  return network.value >> shift === address.value >> shift
}

/** `[::1]:22`, `example.com:2222`, `::1` and `example.com` all split correctly. */
export function splitHostPort(text: string): { host: string; port: number } {
  const trimmed = text.trim()
  const match = /^\[(.+)\](?::(\d+))?$/.exec(trimmed) ?? /^([^:]+):(\d+)$/.exec(trimmed)
  return match
    ? { host: match[1] ?? '', port: Number(match[2] ?? 22) }
    : { host: trimmed, port: 22 }
}
