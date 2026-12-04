import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { RunProfilesFile } from '../shared/protocol'

// Run profiles live in the repo next to the solution, so they can be committed and shared.
const file = (solutionPath: string) => join(dirname(solutionPath), '.ide', 'run-profiles.json')

export function readProfiles(solutionPath: string): RunProfilesFile {
  const path = file(solutionPath)
  if (!existsSync(path)) return { profiles: [] }
  return JSON.parse(readFileSync(path, 'utf8')) as RunProfilesFile
}

export function writeProfiles(solutionPath: string, profiles: RunProfilesFile) {
  const path = file(solutionPath)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify(profiles, null, 2) + '\n')
}
