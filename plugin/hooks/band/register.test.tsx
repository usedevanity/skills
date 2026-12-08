import { expect, test } from 'claude-code/testing'

const VIEW = {
  state: 'on',
  change: { id: 'C-1', phase: 'EXECUTE' },
  owed: [{ id: 'G-1', question: 'How is a plan change charged?', options: [
    { n: 1, label: 'prorate', recommended: false, line: '/devanity decide G-1 1' },
    { n: 2, label: 'full', recommended: true, line: '/devanity decide G-1 2' },
  ] }],
  areas: [],
  go: true,
}
const BAND = { plugin: 'devanity', component: 'AbovePrompt', props: { hasSurvey: false } } as const

test('a press fills the prompt with the line a human would type, and sends nothing', async ($, on) => {
  const filled: string[] = []
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.cwd', () => ({ value: '/repo' }))
  on('session.id', () => ({ value: 's1' }))
  on('process.run', () => ({ value: { exitCode: 0, stdout: JSON.stringify(VIEW), stderr: '' } }))
  on('prompt.fill', (_, e) => { filled.push(e.text); return { isFilled: true, text: e.text } })

  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true })

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    expect((await ui.find({ type: 'Text', text: /G-1/ }))?.text).toContain('C-1 EXECUTE')
    await ui.press({ key: 'o2' })
    await ui.press({ key: 'go' })
    await ui.unmount()
  }
  expect(filled).toEqual(['/devanity decide G-1 2', '/devanity go', '/devanity decide G-1 2', '/devanity go'])
})

test('nothing owed: no band', async ($, on) => {
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.cwd', () => ({ value: '/repo' }))
  on('session.id', () => ({ value: 's1' }))
  on('process.run', () => ({ value: { exitCode: 0, stdout: JSON.stringify({ ...VIEW, owed: [], go: false }), stderr: '' } }))
  on('ui.render', ($, e) => { const { Text } = $.ui.resolve(e); return <Text>engine</Text> })

  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect((await ui.find({ type: 'Text' }))?.text).toBe('engine')
  await ui.unmount()
})

test('a view of another shape is no band', async ($, on) => {
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.cwd', () => ({ value: '/repo' }))
  on('session.id', () => ({ value: 's1' }))
  on('process.run', () => ({ value: { exitCode: 0, stdout: JSON.stringify({ ...VIEW, owed: [{ id: 'G-1', question: 'q' }], areas: [null] }), stderr: '' } }))
  on('ui.render', ($, e) => { const { Text } = $.ui.resolve(e); return <Text>engine</Text> })

  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect((await ui.find({ type: 'Text' }))?.text).toBe('engine')
  await ui.unmount()
})
