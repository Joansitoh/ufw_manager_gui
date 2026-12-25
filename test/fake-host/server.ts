/**
 * A real SSH server on localhost that runs the app's real scripts with `sh`, inside a throwaway
 * directory standing in for /etc, /var, /proc and /sys. Set UFW_BIN to use another `ufw` executable.
 */
import { spawn } from 'node:child_process'
import { generateKeyPairSync } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ssh from 'ssh2'

export const USER = 'deploy'
export const PASSWORD = 'correct horse'

const slashes = (path: string): string => path.replaceAll('\\', '/')
// Git's usr/bin/sh, as bin/sh puts its own folders before our stubs in PATH.
const GIT = 'C:/Program Files/Git/usr/bin'
const WINDOWS = process.platform === 'win32'
const SH = WINDOWS ? `${GIT}/sh.exe` : 'sh'
const NODE = slashes(process.execPath)

export interface FakeHostOptions {
  hostname?: string
  installed?: boolean
  passwordless?: boolean
  /** Public key accepted besides the password. */
  publicKey?: string
  services?: string
  log?: string
  port?: number
}

export interface FakeHost {
  port: number
  root: string
  /** Shortens the app's 90 second safety timer. */
  guardSeconds: number
  /** Every shell command received. */
  commands: string[]
  file(path: string): string
  exists(path: string): boolean
  /** Makes new connections fail while the open ones keep working, like a bad rule would. */
  stopAccepting(): void
  dropClients(): void
  close(): void
}

export const hostKey = (): string =>
  generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
    publicKeyEncoding: { type: 'pkcs1', format: 'pem' }
  }).privateKey

export async function startFakeHost(options: FakeHostOptions = {}): Promise<FakeHost> {
  const root = slashes(mkdtempSync(join(tmpdir(), 'ufwm-')))
  const put = (path: string, content: string, mode = 0o644): void => {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), content, { mode })
  }
  const script = (name: string, body: string): void =>
    put(`bin/${name}`, `#!/bin/sh\n${body}\n`, 0o755)
  const ufw = process.env['UFW_BIN'] ?? `"${NODE}" "${slashes(import.meta.dirname)}/ufw.mjs"`

  put('etc/os-release', 'PRETTY_NAME="Ubuntu 24.04.3 LTS"\n')
  put('sys/class/net/eth0', '')
  put('sys/class/net/lo', '')
  put('proc/sys/net/ipv6/conf', '')
  put('etc/ufw/user.rules', '*filter\n### RULES ###\n### END RULES ###\n')
  put('etc/ufw/user6.rules', '*filter\n### RULES ###\n### END RULES ###\n')
  put('etc/ufw/ufw.conf', 'ENABLED=no\nLOGLEVEL=low\n')
  put(
    'etc/default/ufw',
    'IPV6=yes\nDEFAULT_INPUT_POLICY="DROP"\nDEFAULT_OUTPUT_POLICY="ACCEPT"\nDEFAULT_FORWARD_POLICY="DROP"\nDEFAULT_APPLICATION_POLICY="SKIP"\n'
  )
  if (options.log) put('var/log/ufw.log', options.log)
  put('services', options.services ?? '')

  script('id', 'echo 1000')
  script('uname', `echo ${options.hostname ?? 'web-01'}`)
  script('ss', `cat "${root}/services"`)
  script('ip', 'echo "$4 via 10.0.0.1 dev eth0 src 10.0.0.5 uid 0"')
  script('ufw', `exec ${ufw} "$@"`)
  if (options.installed === false) {
    writeFileSync(join(root, 'ufw.later'), readFileSync(join(root, 'bin/ufw')))
    rmSync(join(root, 'bin/ufw'))
  }
  script(
    'apt-get',
    `[ "$1" = install ] && cp "${root}/ufw.later" "${root}/bin/ufw" && chmod +x "${root}/bin/ufw"; exit 0`
  )
  script(
    'sudo',
    `mode=$1; shift
if [ "$mode" = -n ]; then
  ${options.passwordless ? ':' : 'echo "sudo: a password is required" >&2; exit 1'}
else
  read -r typed
  [ "$typed" = "${PASSWORD}" ] || { echo "Sorry, try again." >&2; exit 1; }
fi
exec "$@"`
  )

  const commands: string[] = []
  const clients = new Set<ssh.Connection>()
  const allowed = options.publicKey ? ssh.utils.parseKey(options.publicKey) : null
  const server = new ssh.Server({ hostKeys: [hostKey()] }, (client) => {
    clients.add(client)
    client.on('close', () => clients.delete(client)).on('error', () => undefined)
    client.on('authentication', (attempt) => {
      const { method, username } = attempt
      if (username !== USER) return attempt.reject()
      if (method === 'password' && attempt.password === PASSWORD) return attempt.accept()
      if (
        method === 'publickey' &&
        allowed &&
        !(allowed instanceof Error) &&
        attempt.key.data.equals(allowed.getPublicSSH()) &&
        (!attempt.signature ||
          allowed.verify(attempt.blob!, attempt.signature, attempt.hashAlgo) === true)
      )
        return attempt.accept()
      return attempt.reject(['password', 'publickey'])
    })
    client.on('ready', () => {
      client.on('session', (accept) => {
        accept().on('exec', (acceptExec, _reject, { command }) => {
          commands.push(command)
          const stream = acceptExec()
          const child = spawn(
            SH,
            [
              '-c',
              command
                .replace(/(?<![\w./:])\/(etc|var|sys|proc)\//g, `${root}/$1/`)
                .replace(':/usr/sbin:/sbin', '') // this computer may have its own ufw
                .replace('(sleep 90;', `(sleep ${host.guardSeconds};`)
            ],
            {
              env: {
                ...process.env,
                FAKE_ROOT: root,
                SSH_CONNECTION: '203.0.113.50 51022 10.0.0.5 22',
                PATH: WINDOWS ? `${root}/bin;${GIT}` : `${root}/bin:/usr/bin:/bin`
              }
            }
          )
          stream.pipe(child.stdin)
          child.stdin.on('error', () => undefined)
          child.stdout.pipe(stream, { end: false })
          child.stderr.pipe(stream.stderr, { end: false })
          child.on('close', (code) => {
            stream.exit(code ?? 1)
            stream.end()
          })
        })
      })
    })
  })
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, '127.0.0.1', resolve))
  let open = true
  const stopAccepting = (): void => {
    if (open) server.close()
    open = false
  }
  const dropClients = (): void => clients.forEach((client) => client.end())
  const host: FakeHost = {
    guardSeconds: 90,
    port: (server.address() as AddressInfo).port,
    root,
    commands,
    file: (path) => readFileSync(join(root, path), 'utf8'),
    exists: (path) => existsSync(join(root, path)),
    stopAccepting,
    dropClients,
    close: () => {
      stopAccepting()
      dropClients()
      rmSync(root, { recursive: true, force: true, maxRetries: 5 })
    }
  }
  return host
}
