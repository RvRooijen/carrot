import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'

export interface Settings {
  lastWorkspace?: string
  // What Settings in the app changes; the renderer knows its shape.
  preferences?: unknown
}

const file = () => join(app.getPath('userData'), 'settings.json')

export function readSettings(): Settings {
  try {
    return JSON.parse(readFileSync(file(), 'utf8'))
  } catch {
    return {}
  }
}

export function updateSettings(change: Partial<Settings>) {
  writeFileSync(file(), JSON.stringify({ ...readSettings(), ...change }, null, 2))
}
