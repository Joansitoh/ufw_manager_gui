import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { connect as tcpConnect } from 'node:net'
import { Client, utils, type ConnectConfig } from 'ssh2'
import { quote } from '../shared/rules'
import { MARK } from '../shared/parse'
import { AppError, type ConnectResult, type HostProfile } from '../shared/types'

const MAX_OUTPUT = 8 * 1024 * 1024
const SECTION = new RegExp(`^${MARK}(\\w+)`, 'gm')

export interface KnownKey {
  type: string
  fingerprint: string
}

export interface ConnectOptions {
  profile: HostProfile
  password: string | undefined
  sudoPassword: string | undefined
  knownKey: KnownKey | undefined
  trustFingerprint: string | null
  onTrusted(key: KnownKey): void
  onClosed(): void
  /** Called as the connection advances, and with each section a script starts. */
  onStep?(this: void, step: string): void
}

/** An open SSH connection. Commands run one at a time, as UFW holds a global lock anyway. */
export class Session {
  private queue: Promise<unknown> = Promise.resolve()
  private changes: Promise<unknown> = Promise.resolve()
  private probes: number[] = []
  private isRoot = false
  closed = false

  private constructor(
    private readonly client: Client,
    readonly profile: HostProfile,
    public sudoPassword: string | undefined,
    private readonly onStep?: (this: void, step: string) => void
  ) {}

  static async open(
    options: ConnectOptions
  ): Promise<Session | Extract<ConnectResult, { status: 'host-key' }>> {
    const { profile, knownKey } = options
    const client = new Client()
    let offered: KnownKey | null = null
    const config: ConnectConfig = {
      host: profile.host,
      port: profile.port,
      username: profile.username,
      readyTimeout: 20_000,
      keepaliveInterval: 15_000,
      keepaliveCountMax: 3,
      ...(await credentials(options)),
      hostVerifier: (key: Buffer): boolean => {
        const parsed = utils.parseKey(key)
        offered = {
          type: parsed instanceof Error ? 'unknown' : parsed.type,
          fingerprint: `SHA256:${createHash('sha256').update(key).digest('base64').replace(/=+$/, '')}`
        }
        const trusted = offered.fingerprint === (options.trustFingerprint ?? knownKey?.fingerprint)
        if (trusted) options.onStep?.('sign-in')
        return trusted
      }
    }

    options.onStep?.('reach')
    try {
      await new Promise<void>((resolve, reject) => {
        client
          .once('ready', resolve)
          .on('error', reject)
          .once('close', () => reject(new Error('The server closed the connection.')))
          .on('keyboard-interactive', (_name, _text, _lang, prompts, finish) => {
            // Only ever answer a single password question; anything else (OTP…) gets nothing.
            const [prompt] = prompts
            const asksPassword = prompts.length === 1 && /password/i.test(prompt?.prompt ?? '')
            finish(asksPassword ? [options.password ?? ''] : [])
          })
          .connect(config)
      })
    } catch (error) {
      client.end()
      const key = offered as KnownKey | null
      if (key && key.fingerprint !== (options.trustFingerprint ?? knownKey?.fingerprint))
        return {
          status: 'host-key',
          fingerprint: key.fingerprint,
          keyType: key.type,
          previous: knownKey?.fingerprint ?? null
        }
      throw connectionError(error as Error & { level?: string; code?: string }, profile)
    }

    if (offered) options.onTrusted(offered)
    options.onStep?.('account')
    const session = new Session(client, profile, options.sudoPassword, options.onStep)
    client.on('close', () => {
      session.closed = true
      options.onClosed()
    })
    try {
      session.isRoot = (await session.exec('id -u', '', 15_000)).stdout.trim() === '0'
    } catch (error) {
      session.close()
      throw error
    }
    return session
  }

  close(): void {
    this.closed = true
    this.client.end()
  }

  /** Runs a whole change, checks included, without any other change of this session in between. */
  exclusive<T>(work: () => Promise<T>): Promise<T> {
    const job = this.changes.then(work)
    this.changes = job.catch(() => undefined)
    return job
  }

  /**
   * Opens a brand-new connection to see if SSH still answers. A `limit` rule blocks whoever
   * connects 6 times in 30 seconds, so checks stop well before causing that themselves.
   */
  async stillReachable(limited: boolean): Promise<boolean> {
    this.probes = this.probes.filter((time) => time > Date.now() - 30_000)
    if (limited && this.probes.length >= 3) return true
    this.probes.push(Date.now())
    return sshAnswers(this.profile)
  }

  /**
   * Runs a shell script as root and returns its marked output. The script must not contain
   * single quotes or backslashes other than the ones `quote` adds, so that it survives any
   * login shell. It gets the SSH connection details as "$1".
   */
  runAsRoot(script: string, timeout = 45_000): Promise<string> {
    const job = this.queue.then(() => this.runNow(script, timeout))
    this.queue = job.catch(() => undefined)
    return job
  }

  private async runNow(script: string, timeout: number): Promise<string> {
    const body = quote(
      `exec </dev/null; export LC_ALL=C PATH="$PATH:/usr/sbin:/sbin"; echo "${MARK}ready"; ${script}`
    )
    const shell = `sh -c ${body} ufwm "$SSH_CONNECTION"`
    const { sudoPassword } = this
    const command = this.isRoot
      ? shell
      : `env LC_ALL=C sudo ${sudoPassword === undefined ? '-n' : '-S'} ${shell}`
    // The script ignores its input, so the password can't leak into it when sudo needs none.
    const input = this.isRoot || sudoPassword === undefined ? '' : `${sudoPassword}\n`
    const { stdout, stderr } = await this.exec(command, input, timeout)
    if (stdout.includes(`${MARK}ready`)) return stdout
    throw sudoError(stderr.slice(0, 4096), this.profile.username)
  }

  private exec(
    command: string,
    input: string,
    timeout: number
  ): Promise<{ stdout: string; stderr: string }> {
    return new Promise((resolve, reject) => {
      if (this.closed)
        return reject(new AppError('NOT_CONNECTED', 'The connection to this server is closed.'))
      const chunks = { stdout: [] as Buffer[], stderr: [] as Buffer[] }
      let size = 0
      const lost = (): void =>
        fail(new AppError('NOT_CONNECTED', 'The connection dropped while running a command.'))
      const timer = setTimeout(
        () => fail(new AppError('REMOTE', 'The server took too long to answer.')),
        timeout
      )
      const settle = (): void => {
        clearTimeout(timer)
        this.client.off('close', lost)
      }
      let stop = (): void => undefined
      const fail = (error: Error): void => {
        settle()
        stop()
        reject(error)
      }
      this.client.once('close', lost)
      this.client.exec(command, (error, stream) => {
        if (error) return fail(new AppError('REMOTE', error.message))
        stop = () => stream.close()
        const collect =
          (kind: 'stdout' | 'stderr') =>
          (chunk: Buffer): void => {
            size += chunk.length
            if (size > MAX_OUTPUT) fail(new AppError('REMOTE', 'The server sent too much data.'))
            else chunks[kind].push(chunk)
            if (kind === 'stdout' && this.onStep)
              for (const [, name] of chunk.toString('latin1').matchAll(SECTION)) this.onStep(name!)
          }
        stream.on('data', collect('stdout'))
        stream.stderr.on('data', collect('stderr'))
        stream.on('error', fail)
        stream.on('close', () => {
          settle()
          resolve({
            stdout: Buffer.concat(chunks.stdout).toString('utf8'),
            stderr: Buffer.concat(chunks.stderr).toString('utf8')
          })
        })
        stream.end(input)
      })
    })
  }
}

async function credentials(options: ConnectOptions): Promise<Partial<ConnectConfig>> {
  const { profile, password } = options
  if (profile.auth === 'agent') {
    const agent =
      process.env['SSH_AUTH_SOCK'] ??
      (process.platform === 'win32' ? String.raw`\\.\pipe\openssh-ssh-agent` : undefined)
    if (!agent) throw new AppError('AUTH', 'No SSH agent is running on this computer.')
    return { agent }
  }
  if (profile.auth === 'password') {
    if (password === undefined)
      throw new AppError('NEEDS_PASSWORD', `Enter the password for ${profile.username}.`)
    return { password, tryKeyboard: true }
  }
  const privateKey = await readFile(profile.keyPath).catch(() => {
    throw new AppError('AUTH', `Can't read the key file ${profile.keyPath}.`)
  })
  const parsed = utils.parseKey(privateKey, password)
  if (parsed instanceof Error) {
    if (/passphrase|decrypt|integrity/i.test(parsed.message))
      throw new AppError(
        'NEEDS_PASSWORD',
        password === undefined
          ? 'This key is protected. Enter its passphrase.'
          : 'That passphrase does not open this key.'
      )
    throw new AppError('AUTH', 'That file is not a private key this app can read.')
  }
  return password === undefined ? { privateKey } : { privateKey, passphrase: password }
}

function connectionError(
  error: Error & { level?: string; code?: string },
  { host, port, username, auth }: HostProfile
): AppError {
  if (error instanceof AppError) return error
  if (error.level === 'client-authentication')
    return auth === 'password'
      ? new AppError('NEEDS_PASSWORD', `The server did not accept that password for ${username}.`)
      : new AppError('AUTH', `The server did not accept this key for ${username}.`)
  const reason: Record<string, string> = {
    ENOTFOUND: `No server found with the name ${host}.`,
    EAI_AGAIN: `Can't look up ${host}. Check your internet connection.`,
    ECONNREFUSED: `${host} refused the connection on port ${port}. Is SSH running there?`,
    ETIMEDOUT: `${host} did not answer on port ${port}.`,
    EHOSTUNREACH: `${host} can't be reached from this computer.`,
    ECONNRESET: `${host} cut the connection.`
  }
  if (error.level === 'client-timeout')
    return new AppError('REMOTE', `${host} did not answer on port ${port}.`)
  return new AppError('REMOTE', reason[error.code ?? ''] ?? error.message)
}

function sudoError(stderr: string, username: string): AppError {
  if (/not in the sudoers|may not run|not allowed to/i.test(stderr))
    return new AppError('NOT_SUDOER', `${username} is not allowed to use sudo on this server.`)
  if (/sudo.*not found|not found.*sudo/i.test(stderr))
    return new AppError('NOT_SUDOER', 'sudo is not installed here. Connect as root instead.')
  if (/password|try again|authentication/i.test(stderr))
    return new AppError('SUDO_PASSWORD', `Enter the sudo password for ${username}.`)
  return new AppError('REMOTE', stderr.trim() || 'The server did not run the command.')
}

async function sshAnswers({ host, port }: HostProfile): Promise<boolean> {
  const attempt = (): Promise<boolean> =>
    new Promise((resolve) => {
      const socket = tcpConnect({ host, port, timeout: 5_000 })
      const finish = (answered: boolean) => (): void => {
        socket.destroy()
        resolve(answered)
      }
      socket.once('data', finish(true)).once('timeout', finish(false)).once('error', finish(false))
      socket.once('close', () => resolve(false))
    })
  return (await attempt()) || attempt()
}
