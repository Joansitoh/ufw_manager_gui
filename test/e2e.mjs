/* global localStorage */
/**
 * Drives the built app through its main flows against the fake SSH host.
 * `npm run test:e2e -- some/folder` also saves screenshots there.
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import electronPath from 'electron'
import { _electron } from 'playwright-core'
import { PASSWORD, startFakeHost, USER } from './fake-host/server.ts'

const shots = process.argv[2]
if (shots) mkdirSync(shots, { recursive: true })

const services = `
tcp LISTEN 0 4096 0.0.0.0:22 0.0.0.0:* users:(("sshd",pid=812,fd=3))
tcp LISTEN 0 511 0.0.0.0:80 0.0.0.0:* users:(("nginx",pid=990,fd=6))
tcp LISTEN 0 511 0.0.0.0:443 0.0.0.0:* users:(("nginx",pid=990,fd=7))
tcp LISTEN 0 244 0.0.0.0:5432 0.0.0.0:* users:(("postgres",pid=1002,fd=6))
tcp LISTEN 0 511 0.0.0.0:6379 0.0.0.0:* users:(("redis-server",pid=1044,fd=6))
tcp LISTEN 0 4096 0.0.0.0:8080 0.0.0.0:* users:(("docker-proxy",pid=1300,fd=4))
udp UNCONN 0 0 127.0.0.53%lo:53 0.0.0.0:* users:(("systemd-resolve",pid=600,fd=13))
`
const sources = ['198.51.100.23', '198.51.100.23', '192.0.2.77', '198.51.100.23', '203.0.113.50']
const log = Array.from({ length: 260 }, (_, i) => {
  const time = `2026-12-25T10:${String(Math.floor(i / 10)).padStart(2, '0')}:${String((i * 7) % 60).padStart(2, '0')}+00:00`
  return `${time} web-01 kernel: [UFW BLOCK] IN=eth0 OUT= MAC=02:42 SRC=${sources[i % 5]} DST=10.0.0.5 LEN=60 PROTO=${i % 9 ? 'TCP' : 'UDP'} SPT=${40000 + i} DPT=${[23, 3389, 6379, 445, 8443][i % 5]}`
}).join('\n')

const host = await startFakeHost({ services, log })
const profile = mkdtempSync(join(tmpdir(), 'ufwm-e2e-'))
const app = await _electron.launch({
  executablePath: electronPath,
  args: ['.', `--user-data-dir=${profile}`],
  colorScheme: null
})
const errors = []
let step = 'start'
let count = 0

try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(45_000)
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()))
  const button = (name, exact = true) => page.getByRole('button', { name, exact })
  const click = (name) => button(name).click()
  const confirm = (name) => page.locator('dialog').getByRole('button', { name }).click()
  const lane = (text) => page.locator('.lane:not(.default)', { hasText: text })
  const idle = () => page.locator('main[aria-busy=false]').waitFor()
  const at = async (name, colorScheme = 'light') => {
    step = name
    console.log(`- ${name}`)
    if (!shots) return
    // The system's own theme, so that the window buttons follow too.
    await app.evaluate(({ nativeTheme }, theme) => (nativeTheme.themeSource = theme), colorScheme)
    await page.waitForTimeout(250)
    await page.screenshot({
      path: join(shots, `${String(++count).padStart(2, '0')}-${name.replaceAll(' ', '-')}.png`)
    })
  }

  await page.getByRole('heading', { name: 'Connect your first server' }).waitFor()
  await at('first run')

  // Servers saved by version 1.x live in localStorage.
  await page.evaluate(
    ([port, username]) =>
      localStorage.setItem(
        'savedHosts',
        JSON.stringify([
          { id: '1', host: `127.0.0.1:${port}`, username, password: '', sshKey: false },
          { id: '2', host: 'db.example.com', username: 'admin', sshKey: true, sshKeyPath: '/id' }
        ])
      ),
    [host.port, USER]
  )
  await page.reload()
  await button(/^127\.0\.0\.1/, false).waitFor()
  assert.equal(await page.evaluate(() => localStorage.getItem('savedHosts')), null)
  await click('Edit 127.0.0.1')
  await page.getByLabel('Name (optional)').fill('web-01')
  await at('edit server')
  await click('Save and connect')

  await page.getByRole('heading', { name: 'Sign in to web-01' }).waitFor()
  await page.locator('dialog input[type=password]').fill('wrong')
  await confirm('Continue')
  await page.getByRole('heading', { name: 'First time on web-01' }).waitFor()
  await at('host key', 'dark')
  await confirm('Trust and connect')
  await page.getByText('did not accept that password').waitFor()
  await page.locator('dialog input[type=password]').fill(PASSWORD)
  await confirm('Continue')

  await page.getByText('The firewall is off').waitFor()
  await at('firewall off')
  await page.getByRole('switch').click()
  await page.getByText('Add a rule for SSH on port 22 first').waitFor()
  await at('turn on')
  await confirm('Turn on')
  await lane('SSH').waitFor()
  await page.getByRole('switch', { name: 'Firewall on' }).waitFor()

  await click('Add rule')
  const editor = page.getByRole('complementary')
  await editor.getByRole('button', { name: 'Web' }).click()
  await at('rule editor')
  await editor.getByRole('button', { name: 'Add rule' }).click()
  await lane('HTTP and HTTPS').waitFor()

  await click('Add rule')
  await editor.getByLabel('Port', { exact: true }).fill('70000')
  await editor.getByText('Ports go from 1 to 65535').waitFor()
  await editor.getByText('Paste a ufw command').click()
  await editor
    .getByLabel('Command', { exact: true })
    .fill('sudo ufw allow from 10.0.0.0/8 to any port 5432 proto tcp comment "App servers"')
  await editor.getByRole('button', { name: 'Read' }).click()
  await editor.getByRole('button', { name: 'Add rule' }).click()
  await lane('App servers').waitFor()

  await click('Log')
  await page.getByRole('heading', { name: 'Most blocked' }).waitFor()
  // Never offer to block the address we are connected from.
  await page.locator('.sources li', { hasText: '203.0.113.50' }).getByText('You').waitFor()
  await at('log')
  await page.getByLabel('Filter the log').fill('198.51.100.23 telnet')
  await page.getByText('Nothing matches').waitFor()
  await page.getByLabel('Filter the log').fill('')
  await button('Block').first().click()
  await editor.getByRole('button', { name: 'Add rule' }).click()
  await lane('198.51.100.23').waitFor()
  await idle()
  assert.match(await page.locator('.lane').first().innerText(), /198\.51\.100\.23/)
  await at('rules')
  await at('rules dark', 'dark')

  await lane('App servers').getByRole('button', { name: 'Move up' }).click()
  await page.getByText('Rule moved.').waitFor()
  await idle()
  assert.match(await page.locator('.lane').nth(2).innerText(), /App servers/)

  await lane('App servers').getByRole('button', { name: 'Edit' }).click()
  await editor.getByLabel('Comment').fill('Backends')
  await editor.getByRole('button', { name: 'Save rule' }).click()
  await lane('Backends').waitFor()
  await idle()

  await lane('SSH').getByRole('button', { name: 'Delete' }).click()
  await confirm('Delete')
  await page.getByRole('heading', { name: 'You could lock yourself out' }).waitFor()
  await at('lockout warning')
  await confirm('Cancel')
  assert.equal(await lane('SSH').count(), 1)

  await lane('Backends').getByRole('button', { name: 'Delete' }).click()
  await confirm('Delete')
  await page.getByText('Rule deleted.').waitFor()
  assert.equal(await lane('Backends').count(), 0)
  await idle()
  await click('Undo the last change')
  await confirm('Undo')
  await lane('Backends').waitFor()
  await idle()

  await click('Services')
  await page.getByText('Published by Docker').waitFor()
  await at('services')
  await click('Settings')
  await page.getByRole('radio', { name: 'High' }).click({ force: true })
  await page.getByText('Logging changed.').waitFor()
  await at('settings')
  assert.match(host.file('etc/ufw/ufw.conf'), /LOGLEVEL=high/)

  host.dropClients()
  await page.getByRole('heading', { name: 'Not connected to web-01' }).waitFor()
  await at('disconnected')
  await click('Connect again')
  await page.locator('dialog input[type=password]').fill(PASSWORD)
  await page.getByLabel('Remember it').check()
  await confirm('Continue')
  await page.getByRole('switch', { name: 'Firewall on' }).waitFor()

  await click('Servers')
  await at('server list')
  assert.ok(!readFileSync(join(profile, 'hosts.json'), 'utf8').includes(PASSWORD))
  assert.ok(!host.commands.join().includes(PASSWORD))
  assert.deepEqual(errors, [])
  console.log('All flows passed.')
} catch (error) {
  console.error(`Failed after "${step}":`, error, errors)
  if (shots) await (await app.firstWindow()).screenshot({ path: join(shots, 'failure.png') })
  process.exitCode = 1
} finally {
  await app.close()
  host.close()
  rmSync(profile, { recursive: true, force: true, maxRetries: 5 })
}
