import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { basename, dirname, resolve } from 'node:path'
import type { WebContents } from 'electron'
import { gitEnv, gitOptions } from './git'
import type { PackageCommand, ProcessKind, RunProfile, TryRunResult, TryRunStep } from '../shared/protocol'

// Build and run as child processes of the main process; their output goes to the window as it comes.
// One session per kind: a run profile can start several processes, stopping the session stops them all.

interface Session {
  procs: Set<ChildProcess>
  stopped: boolean
  // A try run listens along with everything the session prints.
  watch?: (text: string) => void
}

const sessions = new Map<ProcessKind, Session>()

export function build(target: WebContents, path: string) {
  stop('build')
  const session = begin('build')
  spawnIn(target, 'build', session, 'dotnet', ['build', path, '-nologo', '-consoleLoggerParameters:ForceConsoleColor'], { cwd: dirname(path) }).then((code) =>
    end(target, 'build', session, code)
  )
}

// dotnet add package, remove package or restore, in the place of a build. Resolves with the exit code.
export async function packages(target: WebContents, command: PackageCommand) {
  const path = command.kind === 'restore' ? command.path : command.projectPath
  if (!/\.(csproj|sln|slnx)$/i.test(path) || !existsSync(path)) throw new Error(`${path} is not a project or solution`)
  if (command.kind !== 'restore' && !/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(command.id)) throw new Error(`'${command.id}' is not the name of a package`)
  if (command.kind === 'install' && command.version !== null && !/^[0-9][A-Za-z0-9.+-]*$/.test(command.version)) throw new Error(`'${command.version}' is not a version`)

  const args =
    command.kind === 'restore'
      ? ['restore', path]
      : command.kind === 'remove'
        ? ['remove', path, 'package', command.id]
        : ['add', path, 'package', command.id, ...(command.version === null ? [] : ['--version', command.version])]

  stop('build')
  const session = begin('build')
  const code = await spawnIn(target, 'build', session, 'dotnet', args, { cwd: dirname(path) })
  end(target, 'build', session, code)
  return code
}

// A git command that takes long or has something to say, like a push, in the place of a build.
export async function gitCommand(target: WebContents, cwd: string, args: string[]) {
  stop('build')
  const session = begin('build')
  output(target, 'build', `> git ${args.join(' ')}\n`, session)
  const code = await spawnIn(target, 'build', session, 'git', [...gitOptions, ...args], { cwd, env: { ...process.env, ...gitEnv }, prefix: 'git' })
  end(target, 'build', session, code)
  return code
}

export async function run(target: WebContents, projectPath: string) {
  stop('run')
  const session = begin('run')
  const code = await startProject(target, session, projectPath, { cwd: dirname(projectPath) })
  end(target, 'run', session, code)
}

// Steps in order: commands have to finish successfully, projects keep running. Paths are relative to the solution.
export async function runProfile(target: WebContents, solutionDirectory: string, profile: RunProfile, watch?: ProfileWatch) {
  stop('run')
  const session = begin('run')
  session.watch = watch?.text
  const send = (text: string) => output(target, 'run', text, session)

  const env: NodeJS.ProcessEnv = { ...process.env }
  if (profile.envFile) {
    const file = resolve(solutionDirectory, profile.envFile)
    if (existsSync(file)) Object.assign(env, readEnvFile(file))
    else send(`! env file ${profile.envFile} not found, continuing without it\n`)
  }
  Object.assign(env, profile.env)

  // Built first, so what does not compile is in the output: a command like dotnet ef only says that the build failed.
  const toBuild = new Set(profile.steps.flatMap((step) => (step.kind === 'project' ? [resolve(solutionDirectory, step.project)] : [])))
  for (const project of toBuild) {
    if (session.stopped) break
    const name = `Build ${basename(project).replace(/\.\w+$/, '')}`
    send(`\n▶ ${name}\n`)
    const args = ['build', project, '-nologo', '-v', 'q', '-consoleLoggerParameters:ForceConsoleColor']
    const code = await spawnIn(target, 'run', session, 'dotnet', args, { cwd: dirname(project), env, prefix: name })
    if (code !== 0 && !session.stopped) {
      send(`✖ ${name} failed (exit code ${code}), stopping\n`)
      stopSession(session)
      return end(target, 'run', session, code)
    }
  }

  const projects: Promise<number | null>[] = []
  for (const step of profile.steps) {
    if (session.stopped) break

    if (step.kind === 'command') {
      send(`\n▶ ${step.name}\n`)
      const cwd = resolve(solutionDirectory, step.cwd ?? '.')
      const code = await spawnIn(target, 'run', session, step.command, [], { cwd, env, shell: true, prefix: step.name })
      if (!session.stopped) watch?.commandFinished(step.name, code)
      if (code !== 0 && !session.stopped) {
        send(`✖ ${step.name} failed (exit code ${code}), stopping\n`)
        stopSession(session)
        await Promise.all(projects)
        return end(target, 'run', session, code)
      }
    } else {
      const project = resolve(solutionDirectory, step.project)
      const chosen = {
        ...(step.environment && { ASPNETCORE_ENVIRONMENT: step.environment, DOTNET_ENVIRONMENT: step.environment }),
        ...step.env
      }
      send(`\n▶ ${step.name}\n`)
      const started = startProject(target, session, project, {
        cwd: dirname(project),
        env,
        chosen,
        prefix: step.name,
        launchProfile: step.launchProfile,
        args: step.args
      })
      started.then((code) => watch?.projectExited(step.name, code))
      projects.push(started)
    }
  }

  const codes = await Promise.all(projects)
  end(target, 'run', session, session.stopped ? null : (codes.find((c) => c !== 0) ?? 0))
}

export interface ProfileWatch {
  text(text: string): void
  commandFinished(name: string, code: number | null): void
  projectExited(name: string, code: number | null): void
}

const TryRunLimit = 3 * 60_000
// After the last project is ready, a moment longer for what goes wrong right after starting.
const AfterReady = 5_000

// Runs the profile once to see if it comes up: until every project printed its ready line, a step failed or a
// project quit, or the time is up. Then it stops, and what happened goes back for Claude to look at.
export async function tryRunProfile(target: WebContents, solutionDirectory: string, profile: RunProfile): Promise<TryRunResult> {
  const steps: TryRunStep[] = profile.steps.map((step) => ({ name: step.name, kind: step.kind, state: 'not started', ready: step.kind === 'project' ? (step.ready ?? null) : null }))
  const byName = new Map(steps.map((s) => [s.name, s]))
  const lines: string[] = []
  let partial = ''
  let finish: (outcome: TryRunResult['outcome']) => void = () => {}
  const outcome = new Promise<TryRunResult['outcome']>((resolve) => (finish = resolve))
  let settled = false
  let grace: NodeJS.Timeout | null = null
  const settle = (result: TryRunResult['outcome']) => {
    if (settled) return
    settled = true
    finish(result)
  }

  const projectSteps = steps.filter((s) => s.kind === 'project')
  const readyChecks = new Map(projectSteps.map((s) => [s.name, pattern(s.ready)]))
  const allReady = () => projectSteps.every((s) => s.state === 'ready')

  const watch: ProfileWatch = {
    text(text) {
      // Windows ends lines with \r\n; a \r left at the end keeps the patterns below from matching.
      const all = (partial + text.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').replace(/\r/g, '')).split('\n')
      partial = all.pop()!
      for (const line of all) {
        lines.push(line)
        const step = /^▶ (.+)$/.exec(line)?.[1]
        if (step && byName.get(step)?.state === 'not started') byName.get(step)!.state = 'started'
        const prefixed = /^\[([^\]]+)\] (.*)$/.exec(line)
        if (!prefixed) continue
        const [, name, rest] = prefixed
        const owner = byName.get(name)
        if (owner?.kind === 'project' && owner.state === 'started' && readyChecks.get(name)?.(rest)) {
          owner.state = 'ready'
          if (allReady() && !grace) grace = setTimeout(() => settle('ready'), AfterReady)
        }
      }
    },
    commandFinished(name, code) {
      const step = byName.get(name)
      if (!step) return
      step.exitCode = code
      step.state = code === 0 ? 'done' : 'failed'
      if (code !== 0) settle('failed')
    },
    projectExited(name, code) {
      const step = byName.get(name)
      if (!step || code === null) return
      step.state = code === 0 ? 'exited' : 'failed'
      step.exitCode = code
      settle(code === 0 ? 'exited' : 'failed')
    }
  }

  const running = runProfile(target, solutionDirectory, profile, watch)
  // Commands that finished on their own count as done.
  running.then(() => settle(allReady() ? 'ready' : 'exited'))
  const timer = setTimeout(() => settle('timeout'), TryRunLimit)

  const result = await outcome
  clearTimeout(timer)
  if (grace) clearTimeout(grace)
  const stopped = sessions.get('run')
  if (stopped) stopSession(stopped)
  await running
  if (partial) lines.push(partial)
  return { outcome: result, steps, output: tail(lines) }
}

// The ready line is a regex; one that does not compile is looked for as plain text.
function pattern(ready: string | null) {
  if (!ready) return () => false
  try {
    const regex = new RegExp(ready, 'i')
    return (line: string) => regex.test(line)
  } catch {
    return (line: string) => line.toLowerCase().includes(ready.toLowerCase())
  }
}

// The start and the end of a long output: how it began and where it went wrong.
function tail(lines: string[]) {
  const Head = 60
  const Tail = 340
  if (lines.length <= Head + Tail) return lines.join('\n')
  return [...lines.slice(0, Head), `... ${lines.length - Head - Tail} lines left out ...`, ...lines.slice(-Tail)].join('\n')
}

export function stop(which: ProcessKind) {
  const session = sessions.get(which)
  if (session) stopSession(session)
}

export function stopAll() {
  for (const session of sessions.values()) stopSession(session)
}

interface ProjectStart {
  cwd: string
  env?: NodeJS.ProcessEnv
  // Set in the run profile.
  chosen?: Record<string, string>
  prefix?: string
  launchProfile?: string
  args?: string[]
}

// dotnet run. Resolves with the exit code, null when stopped.
function startProject(target: WebContents, session: Session, project: string, start: ProjectStart): Promise<number | null> {
  const env = { ...(start.env ?? process.env), ...start.chosen }
  const args = ['run', '--project', project, ...(start.launchProfile ? ['--launch-profile', start.launchProfile] : []), ...(start.args?.length ? ['--', ...start.args] : [])]
  return spawnIn(target, 'run', session, 'dotnet', args, { cwd: start.cwd, env, prefix: start.prefix })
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

function output(target: WebContents, which: ProcessKind, text: string, session?: Session) {
  session?.watch?.(text)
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
    if (!options.prefix) output(target, which, `> ${[command, ...args].join(' ')}\n`, session)

    const proc = spawn(command, args, { cwd: options.cwd, env, shell: options.shell })
    session.procs.add(proc)

    // With several processes in one output, every line says where it came from.
    let pending = ''
    const send = (text: string) => {
      if (!options.prefix) return output(target, which, text, session)
      const lines = (pending + text).split('\n')
      pending = lines.pop()!
      if (lines.length) output(target, which, lines.map((l) => `[${options.prefix}] ${l}\n`).join(''), session)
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
