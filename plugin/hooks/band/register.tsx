// The band: what devanity is waiting on, above the prompt, one press away.
//
// It decides nothing and records nothing. Its only reading is `devanity-mode.js --band` (the hook's
// own view of the ledger) and its only act is filling the prompt box with the line a human would
// type: the human still sends it, so the typed whole message stays the one human anchor.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { View } from './types'

const view = atom({ plugin: 'devanity', key: 'view' } as const, null)

async function refresh($: EngineInterface) {
  try {
    const cwd = await $.session.cwd()
    const sid = await $.session.id()
    const r = await $.process.run(['node', `${$.plugin.root}/hooks/devanity-mode.js`, '--band', sid], { cwd })
    const read = r.exitCode === 0 ? JSON.parse(r.stdout) : null
    // an older devanity-mode.js prints nothing here, and another shape is not a view
    const ok =
      read &&
      Array.isArray(read.owed) &&
      Array.isArray(read.areas) &&
      read.owed.every((q: any) => q && typeof q.id === 'string' && Array.isArray(q.options)) &&
      read.areas.every((a: any) => a && typeof a.area === 'string' && typeof a.line === 'string')
    const next: View | null = ok ? read : null
    await update($, view, () => next)
  } catch {
    await update($, view, () => null) // no node, no repository: no band, never an error on screen
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const result = await next(e)
    await refresh($)
    return result
  })

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    await refresh($)
    return result
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const v = await read($, view)
    const quiet = e.props.hasSurvey || !v || v.state === 'off' || (!v.owed.length && !v.areas.length && !v.go)
    if (quiet) {
      return next(e)
    }

    const { Box, Button, Text } = $.ui.resolve(e)
    const fill = (text: string) => () => $.prompt.fill({ text })
    const q = v.owed[0]

    return (
      <Box>
        <Text dimColor>
          devanity{v.change ? ` · ${v.change.id} ${v.change.phase}` : ''}
          {q ? ` · ${q.id}: ${q.question}` : ''}
          {v.owed.length > 1 ? ` (+${v.owed.length - 1})` : ''}{' '}
        </Text>
        {q
          ? q.options.map(o => (
              <Button key={`o${o.n}`} label={`${o.n}. ${o.label}${o.recommended ? ' ★' : ''}`} onPress={fill(o.line)} />
            ))
          : null}
        {v.areas.map((a, k) => (
          <Button key={`a${k}`} label={`allow ${a.area}`} onPress={fill(a.line)} />
        ))}
        {v.go ? <Button key="go" label="go" onPress={fill('/devanity go')} /> : null}
        {v.owed.length > 1 || (q && !q.options.length) ? (
          <Button key="pending" label="see all" onPress={fill('/devanity pending')} />
        ) : null}
      </Box>
    )
  })
}
