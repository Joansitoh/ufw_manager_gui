/**
 * Stand-in for the `ufw` command: keeps rules in real user.rules files under $FAKE_ROOT and
 * answers like ufw 0.36.2, but touches no firewall. Only knows the full rule syntax the app uses.
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const root = process.env.FAKE_ROOT
const path = (name) => join(root, name)
const RUNNING = path('running')
const APPS = {
  OpenSSH: ['22/tcp'],
  'Nginx Full': ['80,443/tcp'],
  Samba: ['137,138/udp', '139,445/tcp']
}

const setting = (file, key, value) => {
  const text = readFileSync(path(file), 'utf8')
  if (value !== undefined)
    writeFileSync(path(file), text.replace(new RegExp(`^${key}=.*$`, 'm'), `${key}=${value}`))
  return new RegExp(`^${key}="?([^"\\n]*)`, 'm').exec(text)?.[1]
}
const read = (v6) =>
  readFileSync(path(`etc/ufw/user${v6 ? '6' : ''}.rules`), 'utf8')
    .split('\n')
    .filter((line) => line.startsWith('### tuple'))
const write = (v6, tuples) =>
  writeFileSync(
    path(`etc/ufw/user${v6 ? '6' : ''}.rules`),
    `*filter\n### RULES ###\n${tuples.map((tuple) => `\n${tuple}\n-A stand-in\n`).join('')}### END RULES ###\n`
  )
const fail = (message) => {
  console.error(`ERROR: ${message}`)
  process.exit(1)
}

function power(on) {
  setting('etc/ufw/ufw.conf', 'ENABLED', on ? 'yes' : 'no')
  if (on) writeFileSync(RUNNING, '')
  else rmSync(RUNNING, { force: true })
}

function rule(args) {
  const route = args[0] === 'route' && args.shift()
  const remove = args[0] === 'delete' && args.shift()
  const position = args[0] === 'insert' ? Number(args.splice(0, 2)[1]) : 0
  let action = args.shift()
  if (!['allow', 'deny', 'reject', 'limit'].includes(action)) fail('Invalid syntax')
  const r = { from: 'any', to: 'any', fromPort: 'any', toPort: 'any', proto: 'any' }
  const where = []
  let side
  while (args.length) {
    const word = args.shift()
    if (word === 'in' || word === 'out') {
      if (args[0] === 'on') where.push(`${word}_${args.splice(0, 2)[1]}`)
      else where.push(word)
    } else if (word === 'log' || word === 'log-all') action += `_${word}`
    else if (word === 'from' || word === 'to') r[(side = word)] = args.shift()
    else if (word === 'port') r[`${side}Port`] = args.shift()
    else if (word === 'app') r[`${side}App`] = args.shift()
    else if (word === 'proto' || word === 'comment') r[word] = args.shift()
    else fail(`Invalid token '${word}'`)
  }
  const app = r.toApp ?? r.fromApp
  if (app && !APPS[app]) fail(`Could not find a profile matching '${app}'`)
  const address = r.from === 'any' ? r.to : r.from
  const versions = address === 'any' ? [false, true] : [address.includes(':')]
  // Like UFW, positions count file entries but are checked against the number of rules.
  const total = (v6) =>
    new Set(
      read(v6).map((line) =>
        line.split(' ').length > 10 ? line.replace(/ (tcp|udp|any) \S+/, '') : line
      )
    ).size
  const count4 = total(false)
  for (const v6 of versions) {
    const any = v6 ? '::/0' : '0.0.0.0/0'
    const tuples = (app ? APPS[app] : [`${r.toPort}/${r.proto}`]).map((entry) => {
      const [port, proto] = entry.split('/')
      const end = (value) => (value === 'any' ? any : value)
      const name = (value) => value?.replaceAll(' ', '%20') ?? '-'
      return [
        `### tuple ### ${route ? 'route:' : ''}${action} ${proto}`,
        r.fromApp ? r.toPort : port,
        end(r.to),
        r.fromApp ? port : r.fromPort,
        end(r.from),
        ...(app ? [name(r.toApp), name(r.fromApp)] : []),
        where.join('!') || 'in'
      ].join(' ')
    })
    const rules = read(v6)
    const bare = (tuple) => tuple.replace(/ comment=.*/, '')
    const suffix = v6 ? ' (v6)' : ''
    const known = rules.some((other) => tuples.includes(bare(other)))
    const traffic = (tuple) =>
      bare(tuple).replace(/^### tuple ### (route:)?[a-z]+(_log(-all)?)? /, '$1')
    const same = rules.findIndex((other) => traffic(other) === traffic(tuples[0]))
    if (remove) {
      write(
        v6,
        rules.filter((other) => !tuples.includes(bare(other)))
      )
      console.log((known ? 'Rule deleted' : 'Could not delete non-existent rule') + suffix)
      continue
    }
    if (known) {
      console.log(`Skipping ${position ? 'inserting' : 'adding'} existing rule${suffix}`)
      continue
    }
    const index = position ? position - (v6 ? count4 : 0) : rules.length + 1
    if (index < 1 || (position && index > total(v6))) fail(`Invalid position '${position}'`)
    const comment = r.comment ? ` comment=${Buffer.from(r.comment).toString('hex')}` : ''
    if (same !== -1) {
      if (position) console.log(`Skipping inserting existing rule${suffix}`)
      else
        write(v6, rules.toSpliced(same, tuples.length, ...tuples.map((tuple) => tuple + comment)))
      continue
    }
    write(v6, rules.toSpliced(index - 1, 0, ...tuples.map((tuple) => tuple + comment)))
    console.log((position ? 'Rule inserted' : 'Rule added') + suffix)
  }
}

const args = process.argv.slice(2).filter((arg) => arg !== '--force')
switch (args[0]) {
  case 'version':
    console.log('ufw 0.36.2\nCopyright 2008-2023 Canonical Ltd.')
    break
  case 'status':
    console.log(`Status: ${existsSync(RUNNING) ? 'active' : 'inactive'}`)
    break
  case 'enable':
  case 'disable':
    power(args[0] === 'enable')
    break
  case 'reload':
    power(setting('etc/ufw/ufw.conf', 'ENABLED') === 'yes')
    console.log('Firewall reloaded')
    break
  case 'reset':
    power(false)
    write(false, [])
    write(true, [])
    break
  case 'default': {
    const chain = { incoming: 'INPUT', outgoing: 'OUTPUT', routed: 'FORWARD' }[args[2]]
    const policy = { allow: '"ACCEPT"', deny: '"DROP"', reject: '"REJECT"' }[args[1]]
    setting('etc/default/ufw', `DEFAULT_${chain}_POLICY`, policy)
    console.log(`Default ${args[2]} policy changed to '${args[1]}'`)
    break
  }
  case 'logging':
    setting('etc/ufw/ufw.conf', 'LOGLEVEL', args[1])
    break
  case 'app':
    console.log(
      Object.entries(APPS)
        .map(
          ([name, ports]) =>
            `Profile: ${name}\nTitle: ${name} server\nDescription: Test profile\n\n${ports.length > 1 || ports[0].includes(',') ? 'Ports' : 'Port'}:\n  ${ports.join('\n  ')}`
        )
        .join('\n\n--\n\n')
    )
    break
  default:
    rule(args)
}
