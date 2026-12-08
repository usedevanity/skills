// The band's state: one reading of `devanity-mode.js --band`, refreshed when a turn ends.
export type Option = { n: number; label: string; recommended: boolean; line: string }
export type View = {
  state: string
  change: { id: string; phase: string } | null
  owed: { id: string; question: string; options: Option[] }[]
  areas: { area: string; line: string }[]
  go: boolean
  receipt: string
}

declare module 'claude-code' {
  interface PluginState {
    devanity: { view: View | null }
  }
}
