import { spawn } from 'node:child_process'
import type { GitResult } from '../shared/protocol'

// git as the person has it installed, with their own config and credentials. Quick questions and changes come back as
// a whole; what takes long and talks, like a push, runs in the Build panel instead (processes.ts).

// Never waits for a terminal or an editor, as there is none.
export const gitEnv = {
  GIT_TERMINAL_PROMPT: '0',
  GIT_EDITOR: 'true',
  GIT_MERGE_AUTOEDIT: 'no',
  LC_ALL: 'C'
}

// Paths as they are, also with letters outside ASCII.
export const gitOptions = ['-c', 'core.quotepath=false', '-c', 'color.ui=false']

// binary: the output and the input byte for byte, one character per byte, for a patch of a file that is not UTF-8.
export function git(cwd: string, args: string[], input?: string, binary = false): Promise<GitResult> {
  return new Promise((resolve) => {
    // Without the locks that a status takes for itself, it does not get in the way of a git in a terminal.
    const child = spawn('git', [...gitOptions, ...args], { cwd, env: { ...process.env, ...gitEnv, GIT_OPTIONAL_LOCKS: '0' }, windowsHide: true })
    const out: Buffer[] = []
    const err: Buffer[] = []
    child.stdout.on('data', (chunk: Buffer) => out.push(chunk))
    child.stderr.on('data', (chunk: Buffer) => err.push(chunk))
    child.on('error', (error) => resolve({ code: -1, out: '', err: error.message }))
    child.on('close', (code) =>
      resolve({ code: code ?? -1, out: Buffer.concat(out).toString(binary ? 'latin1' : 'utf8'), err: Buffer.concat(err).toString('utf8') })
    )
    child.stdin.on('error', () => {})
    child.stdin.end(input === undefined ? undefined : Buffer.from(input, binary ? 'latin1' : 'utf8'))
  })
}
