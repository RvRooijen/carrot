import { spawn, type ChildProcess } from 'node:child_process'
import { dirname } from 'node:path'
import type { WebContents } from 'electron'
import type { ProcessKind } from '../shared/protocol'

// Build and run as child processes of the main process; their output goes to the window as it comes.
// The renderer can only ask for these two commands, not for arbitrary ones.

const running = new Map<ProcessKind, ChildProcess>()

export function build(target: WebContents, path: string) {
  start(target, 'build', ['build', path, '-nologo'], dirname(path))
}

export function run(target: WebContents, projectPath: string) {
  start(target, 'run', ['run', '--project', projectPath], dirname(projectPath))
}

export function stop(kind: ProcessKind) {
  const proc = running.get(kind)
  if (!proc?.pid) return

  // dotnet run starts the app as a child of its own; only killing the tree stops both.
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'])
  else proc.kill()
}

export function stopAll() {
  for (const kind of running.keys()) stop(kind)
}

function start(target: WebContents, kind: ProcessKind, args: string[], cwd: string) {
  stop(kind)

  const proc = spawn('dotnet', args, {
    cwd,
    env: { ...process.env, DOTNET_CLI_UI_LANGUAGE: 'en', DOTNET_NOLOGO: '1' }
  })
  running.set(kind, proc)

  const send = (text: string) => {
    if (!target.isDestroyed()) target.send('process:output', kind, text)
  }

  send(`> dotnet ${args.join(' ')}\n`)
  proc.stdout.setEncoding('utf8').on('data', send)
  proc.stderr.setEncoding('utf8').on('data', send)
  proc.on('error', (error) => send(`${error.message}\n`))
  proc.on('close', (code) => {
    if (running.get(kind) === proc) running.delete(kind)
    if (!target.isDestroyed()) target.send('process:exit', kind, code)
  })
}
