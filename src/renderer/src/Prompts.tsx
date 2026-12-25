import type { ReactNode } from 'react'
import { useStore, type Prompt } from './store'
import { Dialog, formText } from './ui'

export function Prompts(): ReactNode {
  const prompt = useStore((state) => state.prompt)
  // A new prompt object is a new dialog, even right after another of the same kind.
  return prompt && <PromptDialog key={JSON.stringify(prompt)} prompt={prompt} />
}

function PromptDialog({ prompt }: { prompt: Prompt }): ReactNode {
  switch (prompt.kind) {
    case 'host-key':
      return (
        <Dialog
          title={
            prompt.previous
              ? `The key of ${prompt.name} has changed`
              : `First time on ${prompt.name}`
          }
          action={prompt.previous ? 'Trust the new key' : 'Trust and connect'}
          danger={Boolean(prompt.previous)}
          onCancel={() => prompt.done(false)}
          onSubmit={() => prompt.done(true)}
        >
          <p>
            {prompt.previous
              ? 'This happens when a server is reinstalled, but also when someone intercepts the connection. Don’t continue unless you know why it changed.'
              : 'Check that this fingerprint is your server’s before sending it a password. You will only be asked once.'}
          </p>
          <dl className="facts">
            {prompt.previous && (
              <>
                <dt>Before</dt>
                <dd>
                  <code>{prompt.previous}</code>
                </dd>
              </>
            )}
            <dt>{prompt.previous ? 'Now' : 'Fingerprint'}</dt>
            <dd>
              <code>{prompt.fingerprint}</code>
            </dd>
            <dt>Type</dt>
            <dd>{prompt.keyType}</dd>
          </dl>
          <p className="muted">
            To see it on the server: <code>ssh-keygen -lf /etc/ssh/ssh_host_*_key.pub</code>
          </p>
        </Dialog>
      )
    case 'password':
      return (
        <Dialog
          title={prompt.title}
          action="Continue"
          onCancel={() => prompt.done(null)}
          onSubmit={(data) =>
            prompt.done({
              password: formText(data, 'password'),
              remember: data.has('remember')
            })
          }
        >
          <label htmlFor="prompt-password">{prompt.message}</label>
          <input
            id="prompt-password"
            name="password"
            type="password"
            autoComplete="off"
            autoFocus
            required
          />
          <label className="check">
            <input type="checkbox" name="remember" />
            Remember it, encrypted by this computer
          </label>
        </Dialog>
      )
    case 'confirm':
      return (
        <Dialog
          title={prompt.title}
          action={prompt.action}
          danger={prompt.danger}
          onCancel={() => prompt.done(null)}
          onSubmit={(data) => prompt.done({ option: data.has('option') })}
        >
          <p>{prompt.message}</p>
          {prompt.option && (
            <label className="check">
              <input type="checkbox" name="option" defaultChecked />
              {prompt.option}
            </label>
          )}
          {prompt.commands && <pre className="commands">{prompt.commands.join('\n')}</pre>}
        </Dialog>
      )
  }
}
