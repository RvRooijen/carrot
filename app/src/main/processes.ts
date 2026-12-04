import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import type { WebContents } from 'electron'
import type { ProcessKind, RunProfile } from '../shared/protocol'

// Build and run as child processes of the main process; their output goes to the window as it comes.
// One session per kind: a run profile can start several processes, stopping the session stops them all.

interface Session {
  procs: Set<ChildProcess>
  stopped: boolean
}

const sessions = new Map<ProcessKind, Session>()

export function build(target: WebContents, path: string) {
  stop('build')
  const session = begin('build')
  spawnIn(target, 'build', session, 'dotnet', ['build', path, '-nologo', '-consoleLoggerParameters:ForceConsoleColor'], { cwd: dirname(path) }).then((code) =>
    end(target, 'build', session, code)
  )
}

export function run(target: WebContents, projectPath: string) {
  stop('run')
  const session = begin('run')
  spawnIn(target, 'run', session, 'dotnet', ['run', '--project', projectPath], { cwd: dirname(projectPath) }).then((code) =>
    end(target, 'run', session, code)
  )
}

// Steps in order: commands have to finish successfully, projects keep running. Paths are relative to the solution.
export async function runProfile(target: WebContents, solutionDirectory: string, profile: RunProfile) {
  stop('run')
  const session = begin('run')
  const send = (text: string) => output(target, 'run', text)

  const env: NodeJS.ProcessEnv = { ...process.env }
  if (profile.envFile) {
    const file = resolve(solutionDirectory, profile.envFile)
    if (existsSync(file)) Object.assign(env, readEnvFile(file))
    else send(`! env file ${profile.envFile} not found, continuing without it\n`)
  }
  Object.assign(env, profile.env)

  const projects: Promise<number | null>[] = []
  for (const step of profile.steps) {
    if (session.stopped) break

    if (step.kind === 'command') {
      send(`\n▶ ${step.name}\n`)
      const cwd = resolve(solutionDirectory, step.cwd ?? '.')
      const code = await spawnIn(target, 'run', session, step.command, [], { cwd, env, shell: true, prefix: step.name })
      if (code !== 0 && !session.stopped) {
        send(`✖ ${step.name} failed (exit code ${code}), stopping\n`)
        stopSession(session)
        await Promise.all(projects)
        return end(target, 'run', session, code)
      }
    } else {
      const project = resolve(solutionDirectory, step.project)
      const args = ['run', '--project', project, ...(step.launchProfile ? ['--launch-profile', step.launchProfile] : []), ...(step.args?.length ? ['--', ...step.args] : [])]
      const stepEnv = {
        ...env,
        ...(step.environment && { ASPNETCORE_ENVIRONMENT: step.environment, DOTNET_ENVIRONMENT: step.environment }),
        ...step.env
      }
      send(`\n▶ ${step.name}\n`)
      projects.push(spawnIn(target, 'run', session, 'dotnet', args, { cwd: dirname(project), env: stepEnv, prefix: step.name }))
    }
  }

  const codes = await Promise.all(projects)
  end(target, 'run', session, session.stopped ? null : (codes.find((c) => c !== 0) ?? 0))
}

export function stop(which: ProcessKind) {
  const session = sessions.get(which)
  if (session) stopSession(session)
}

export function stopAll() {
  for (const session of sessions.values()) stopSession(session)
}

function begin(which: ProcessKind) {
  const session: Session = { procs: new Set(), stopped: false }
  sessions.set(which, session)
  return session
}

function end(target: WebContents, which: ProcessKind, session: Session, code: number | null) {
  if (sessions.get(which) !== session) return
  sessions.delete(which)
  if (!target.isDestroyed()) target.send('process:exit', which, code)
}

function stopSession(session: Session) {
  session.stopped = true
  for (const proc of session.procs) killTree(proc)
}

// dotnet run starts the app as a child of its own; only killing the tree stops both.
function killTree(proc: ChildProcess) {
  if (!proc.pid) return
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'])
  else proc.kill()
}

function output(target: WebContents, which: ProcessKind, text: string) {
  if (!target.isDestroyed()) target.send('process:output', which, text)
}

// Resolves with the exit code, or null when it was killed.
function spawnIn(
  target: WebContents,
  which: ProcessKind,
  session: Session,
  command: string,
  args: string[],
  options: { cwd: string; env?: NodeJS.ProcessEnv; shell?: boolean; prefix?: string }
): Promise<number | null> {
  return new Promise((resolveExit) => {
    // Output goes through a pipe, so the processes would leave out their colors without being told otherwise.
    const env = {
      ...(options.env ?? process.env),
      DOTNET_CLI_UI_LANGUAGE: 'en',
      DOTNET_NOLOGO: '1',
      DOTNET_SYSTEM_CONSOLE_ALLOW_ANSI_COLOR_REDIRECTION: '1',
      FORCE_COLOR: '1'
    }
    if (!options.prefix) output(target, which, `> ${[command, ...args].join(' ')}\n`)

    const proc = spawn(command, args, { cwd: options.cwd, env, shell: options.shell })
    session.procs.add(proc)

    // With several processes in one output, every line says where it came from.
    let pending = ''
    const send = (text: string) => {
      if (!options.prefix) return output(target, which, text)
      const lines = (pending + text).split('\n')
      pending = lines.pop()!
      if (lines.length) output(target, which, lines.map((l) => `[${options.prefix}] ${l}\n`).join(''))
    }

    proc.stdout!.setEncoding('utf8').on('data', send)
    proc.stderr!.setEncoding('utf8').on('data', send)
    proc.on('error', (error) => send(`${error.message}\n`))
    proc.on('close', (code) => {
      if (pending) send('\n')
      session.procs.delete(proc)
      resolveExit(session.stopped ? null : code)
    })
  })
}

function readEnvFile(path: string) {
  const values: Record<string, string> = {}
  for (const raw of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const match = /^(?:export\s+)?([\w.]+)\s*=\s*(.*)$/.exec(line)
    if (!match) continue
    let value = match[2]
    if (/^(['"]).*\1$/.test(value)) value = value.slice(1, -1)
    values[match[1]] = value
  }
  return values
}
