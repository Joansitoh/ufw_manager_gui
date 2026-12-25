import { randomBytes } from 'node:crypto'
import { MARK, parseLogs, parseSnapshot, sections } from '../shared/parse'
import { commandsFor, predict, sameRule, showCommand, sshDecision } from '../shared/rules'
import {
  AppError,
  type Change,
  type ChangeResult,
  type LogEntry,
  type Snapshot
} from '../shared/types'
import type { Session } from './ssh'

// Shell fragments. No single quotes or backslashes allowed, see Session.runAsRoot.
const SUM =
  'cat /etc/ufw/user.rules /etc/ufw/user6.rules /etc/ufw/ufw.conf /etc/default/ufw | cksum'
const SNAPSHOT = `
s() { echo; echo "${MARK}$1"; }
s os; (. /etc/os-release && echo "$PRETTY_NAME") 2>/dev/null
s host; uname -n
s path; echo "$1"; c=\${1%% *}; [ -n "$c" ] && ip -o route get "$c" 2>/dev/null
s ifaces; ls /sys/class/net 2>/dev/null
s services; ss -H -tulnp 2>/dev/null
if command -v ufw >/dev/null 2>&1; then
s version; ufw version
s status; ufw status 2>&1
s defaults; cat /etc/default/ufw; [ -d /proc/sys/net/ipv6 ] || echo NO_KERNEL_IPV6=1
s conf; cat /etc/ufw/ufw.conf
s rules4; grep "^### tuple ###" /etc/ufw/user.rules
s rules6; grep "^### tuple ###" /etc/ufw/user6.rules
s apps; ufw app info all 2>/dev/null
s sum; ${SUM}
s undo; stat -c %Y /var/lib/ufw-manager-gui/undo 2>/dev/null
s undosum; cat /var/lib/ufw-manager-gui/undo/after 2>/dev/null
fi
s end
`

const STATE = '/var/lib/ufw-manager-gui/undo'
const GUARD_SECONDS = 90

/**
 * Start of every script that changes something. The configuration is copied first, and `fail`
 * puts it back. Losing the connection halfway doesn't stop the script, nor `ufw`: `run` keeps its
 * output from going straight to a connection that may be gone, which would make it fail. `put`
 * replaces files in one go, as fail2ban may be reading them. `token`
 * marks the copy as ours, so that a late rollback never undoes somebody else's change.
 */
const begin = (token: string): string => `
trap "" PIPE HUP
D=${STATE}; T=${token}
run() { out=$("$@" 2>&1); code=$?; echo "$out"; return $code; }
put() { cp -p "$1" "$2.ufwm" && mv -f "$2.ufwm" "$2"; }
restore() {
for f in "$1"/*.rules "$1/ufw.conf"; do put "$f" "/etc/ufw/\${f##*/}" || return 1; done
put "$1/default" /etc/default/ufw || return 1
if grep -qi "^ENABLED=yes" /etc/ufw/ufw.conf; then run ufw reload; else run ufw --force disable; fi
}
fail() {
if restore "$D.new"; then rm -rf "$D.new"; echo; echo "${MARK}failed"; else echo; echo "${MARK}broken"; fi
exit 1
}
refuse() { echo "$1"; echo "${MARK}failed"; exit 1; }
save() (
umask 077
if [ -d "$D.new" ]; then mv "$D.new" "$D.kept-$(date +%s)" || exit 1; fi
mkdir "$D.new" && cp -p /etc/ufw/*.rules /etc/ufw/ufw.conf "$D.new/" &&
cp -p /etc/default/ufw "$D.new/default" && echo "$T" >"$D.new/token"
)
keep() { ${SUM} >"$D.new/after"; rm -rf "$D" && mv "$D.new" "$D"; }
ours() { [ "$(cat "$D/token" 2>/dev/null)" = "$T" ]; }
exec 2>&1; echo "${MARK}change"
(umask 077; mkdir -p /var/lib/ufw-manager-gui)
exec 9>"$D.lock"
if command -v flock >/dev/null; then flock -w 30 9 || refuse "Another change is still running."; fi
`
/** Tools such as fail2ban also edit the rules, which would shift the positions worked out here. */
const save = (sum: string): string => `
[ "$(${SUM})" = "${sum}" ] || refuse "The rules changed on the server just now. Try again."
save || refuse "Could not back up the current rules."
`

/**
 * Goes back on its own unless `confirm` arrives, in case the change cuts us off completely.
 * Whoever manages to remove the `.wait` file decides, so only one of them can win.
 */
const GUARD = `
echo "$T" >"$D.wait"
(sleep ${GUARD_SECONDS}; exec 9>"$D.lock"; if command -v flock; then flock -w 120 9 || exit; fi
[ "$(cat "$D.wait")" = "$T" ] && ours && rm "$D.wait" && restore "$D") </dev/null >/dev/null 2>&1 9>&- &
`
const confirm = (token: string): string => `
D=${STATE}; exec 2>/dev/null
[ "$(cat "$D.wait")" = ${token} ] && rm "$D.wait" && exit 0
if [ "$(cat "$D/token")" = ${token} ]; then echo "${MARK}reverted"; fi
`
const ROLL_BACK = `
rm -f "$D.wait"; ours || refuse "Somebody else has changed the rules since."
restore "$D" || { echo "${MARK}broken"; exit 1; }
`

const INSTALL = `
echo "${MARK}install"; exec 2>&1; export DEBIAN_FRONTEND=noninteractive
if command -v apt-get >/dev/null; then apt-get update -q && apt-get install -y -q ufw
elif command -v dnf >/dev/null; then dnf install -y ufw
elif command -v pacman >/dev/null; then pacman -S --noconfirm --needed ufw
elif command -v zypper >/dev/null; then zypper --non-interactive install ufw
elif command -v apk >/dev/null; then apk add ufw
else echo "No supported package manager found."; fi
`

const LOGS = `
echo "${MARK}logs"
if [ -s /var/log/ufw.log ]; then tail -n 1000 /var/log/ufw.log
else journalctl -k -q --no-pager -o short-iso -n 50000 2>/dev/null | grep -F "[UFW " | tail -n 1000; fi
`

async function runSnapshot(
  session: Session,
  before = '',
  timeout?: number
): Promise<{ snapshot: Snapshot; part: Record<string, string> }> {
  const output = await session.runAsRoot(before + SNAPSHOT, timeout)
  const part = sections(output)
  if ('broken' in part)
    throw new AppError(
      'REMOTE',
      `${cleanOutput(part['change'])}\nThe previous rules could not be restored either. They are saved on the server in ${STATE}.new or ${STATE}.`
    )
  if ('failed' in part)
    throw new AppError(
      'REMOTE',
      `${cleanOutput(part['change']) || 'UFW rejected the change.'}\nNothing was changed.`
    )
  if (!('end' in part)) throw new AppError('REMOTE', 'The server sent an incomplete answer.')
  return { snapshot: parseSnapshot(output), part }
}

const cleanOutput = (text = ''): string =>
  text
    .replace(/^WARN: .*$/gm, '')
    .replace(/^ERROR: /gm, '')
    .replace(/\n{2,}/g, '\n')
    .trim()

export async function readSnapshot(session: Session): Promise<Snapshot> {
  return (await runSnapshot(session)).snapshot
}

export async function install(session: Session): Promise<Snapshot> {
  const { snapshot, part } = await runSnapshot(session, INSTALL, 300_000)
  if (!snapshot.installed)
    throw new AppError('REMOTE', cleanOutput(part['install']).split('\n').slice(-6).join('\n'))
  return snapshot
}

export async function readLogs(session: Session): Promise<LogEntry[]> {
  return parseLogs(sections(await session.runAsRoot(LOGS))['logs'] ?? '')
}

export const applyChange = (
  session: Session,
  change: Change,
  force: boolean
): Promise<ChangeResult> => session.exclusive(() => applyNow(session, change, force))

async function applyNow(session: Session, change: Change, force: boolean): Promise<ChangeResult> {
  // Always start from the server's current state: positions seen on screen may be stale.
  const current = await readSnapshot(session)
  if (!current.installed) throw new AppError('REMOTE', 'UFW is not installed on this server.')
  assertFresh(change, current)

  const before = sshDecision(current)
  const predicted = predict(change, current)
  const expected = sshDecision(predicted)
  if (before.open && !expected.open && !force)
    throw new AppError('LOCKOUT', lockoutMessage(predicted, expected.rule === null))

  const commands = commandsFor(change, current).map(showCommand)
  const guarded =
    !force && change.kind !== 'logging' && (predicted.active || change.kind === 'undo')
  if (!/^\d+ \d+$/.test(current.sum))
    throw new AppError('REMOTE', 'Could not read the UFW settings of this server.')
  const token = randomBytes(8).toString('hex')
  const steps =
    change.kind === 'undo'
      ? 'restore "$D" || fail\n'
      : commands.map((command) => `run ${command} || fail\n`).join('')
  const script = `${begin(token)}${save(current.sum)}${steps}keep\n${guarded ? GUARD : ''}`

  let result: Awaited<ReturnType<typeof runSnapshot>>
  try {
    result = await runSnapshot(session, script, 60_000 + commands.length * 3_000)
  } catch (error) {
    if (guarded && error instanceof AppError && error.code === 'NOT_CONNECTED')
      throw new AppError(
        'NOT_CONNECTED',
        'The connection was lost during the change. If it was applied, the server goes back to the previous rules within two minutes.'
      )
    throw error
  }
  const { snapshot, part } = result

  const problem = guarded && before.open ? await problemAfter(session, change, snapshot) : null
  if (problem) {
    // The connection we already have survives firewall changes, so it can still fix this.
    await runSnapshot(session, begin(token) + ROLL_BACK, 90_000)
    throw new AppError('ROLLED_BACK', `${problem} The change was reverted.`)
  }
  if (guarded && 'reverted' in sections(await session.runAsRoot(confirm(token))))
    throw new AppError(
      'ROLLED_BACK',
      'The change took too long to check, so the server went back to the previous rules.'
    )
  return { snapshot, commands, output: cleanOutput(part['change']) }
}

/** Compares the real outcome with what was meant, as predictions can be wrong. */
async function problemAfter(
  session: Session,
  change: Change,
  snapshot: Snapshot
): Promise<string | null> {
  const wanted =
    change.kind === 'add' ? change.rules : change.kind === 'replace' ? [change.rule] : []
  if (wanted.some((rule) => !snapshot.rules.some((other) => sameRule(rule, other))))
    return 'UFW did not keep the rule as requested.'
  if (!snapshot.active) return null
  const { open, rule } = sshDecision(snapshot)
  if (open && (await session.stillReachable(rule?.action === 'limit'))) return null
  return 'After this change the server no longer accepted new SSH connections.'
}

function assertFresh(change: Change, current: Snapshot): void {
  const ids = change.kind === 'delete' ? change.ids : change.kind === 'replace' ? [change.id] : []
  if ('before' in change && change.before) ids.push(change.before)
  if (ids.some((id) => !current.rules.some((rule) => rule.id === id)))
    throw new AppError('REMOTE', 'The rules on the server changed in the meantime. Refresh first.')
  if (change.kind === 'undo' && !current.undoAt)
    throw new AppError('REMOTE', 'There is no earlier state to go back to.')
}

function lockoutMessage({ ssh, ipv6 }: Snapshot, byDefault: boolean): string {
  if (ssh?.client.includes(':') && !ssh.client.includes('.') && !ipv6)
    return 'You are connected over IPv6, but IPv6 is turned off in this server’s UFW settings, so it would block you. You could lose access to the server.'
  const reason = byDefault ? 'no rule would allow it' : 'another rule would block it'
  return `This would stop new SSH connections from ${ssh?.client} to port ${ssh?.port}: ${reason}. You could lose access to the server.`
}
