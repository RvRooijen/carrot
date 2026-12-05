import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { basename, delimiter, dirname, join, resolve } from 'node:path'
import type { WebContents } from 'electron'
import type { ProcessKind, RunPreparation, RunProfile } from '../shared/protocol'
import { beginRun, endRun, post, probePort } from './probes'

// Build and run as child processes of the main process; their output goes to the window as it comes.
// One session per kind: a run profile can start several processes, stopping the session stops them all.

interface Session {
  procs: Set<ChildProcess>
  stopped: boolean
  runId: string
}

// With views on the canvas, a project is not started with dotnet run: it is built, the server copies the build
// with the views' methods rewritten (prepareRun), and the copy is started with Ide.Probe as startup hook, with
// what dotnet run would take from launchSettings.json.
export interface ViewHooks {
  hasViews(): Promise<boolean>
  prepare(projectPath: string): Promise<RunPreparation>
}

let viewHooks: ViewHooks | null = null

export function setViewHooks(hooks: ViewHooks) {
  viewHooks = hooks
}

const sessions = new Map<ProcessKind, Session>()

export function build(target: WebContents, path: string) {
  stop('build')
  const session = begin('build')
  spawnIn(target, 'build', session, 'dotnet', ['build', path, '-nologo', '-consoleLoggerParameters:ForceConsoleColor'], { cwd: dirname(path) }).then((code) =>
    end(target, 'build', session, code)
  )
}

export async function run(target: WebContents, projectPath: string) {
  stop('run')
  const session = begin('run')
  beginRun(target, session.runId, basename(projectPath, '.csproj'))
  const code = await startProject(target, session, projectPath, { cwd: dirname(projectPath) })
  end(target, 'run', session, code)
}

// Steps in order: commands have to finish successfully, projects keep running. Paths are relative to the solution.
export async function runProfile(target: WebContents, solutionDirectory: string, profile: RunProfile) {
  stop('run')
  const session = begin('run')
  beginRun(target, session.runId, profile.name)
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
      const chosen = {
        ...(step.environment && { ASPNETCORE_ENVIRONMENT: step.environment, DOTNET_ENVIRONMENT: step.environment }),
        ...step.env
      }
      send(`\n▶ ${step.name}\n`)
      projects.push(
        startProject(target, session, project, {
          cwd: dirname(project),
          env,
          chosen,
          prefix: step.name,
          launchProfile: step.launchProfile,
          args: step.args
        })
      )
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

interface ProjectStart {
  cwd: string
  env?: NodeJS.ProcessEnv
  // Set in the run profile; wins over launchSettings.json.
  chosen?: Record<string, string>
  prefix?: string
  launchProfile?: string
  args?: string[]
}

// dotnet run, or with views: build, rewrite, start the copy. Resolves with the exit code, null when stopped.
async function startProject(target: WebContents, session: Session, project: string, start: ProjectStart): Promise<number | null> {
  const send = (text: string) => output(target, 'run', start.prefix ? `[${start.prefix}] ${text}` : text)
  const env = { ...(start.env ?? process.env), ...start.chosen }
  const withViews = viewHooks ? await viewHooks.hasViews().catch(() => false) : false

  if (!withViews) {
    const args = ['run', '--project', project, ...(start.launchProfile ? ['--launch-profile', start.launchProfile] : []), ...(start.args?.length ? ['--', ...start.args] : [])]
    return spawnIn(target, 'run', session, 'dotnet', args, { cwd: start.cwd, env, prefix: start.prefix })
  }

  const built = await spawnIn(target, 'run', session, 'dotnet', ['build', project, '-nologo', '-consoleLoggerParameters:ForceConsoleColor'], {
    cwd: start.cwd,
    env,
    prefix: start.prefix
  })
  if (built !== 0 || session.stopped) return built

  const prepared = await viewHooks!.prepare(project).catch((error: Error) => ({ active: false, message: `Views not attached: ${error.message}` }) as RunPreparation)
  for (const warning of prepared.warnings ?? []) send(`! ${warning}\n`)
  const launch = launchSettings(project, start.launchProfile)
  const args = [...launch.args, ...(start.args ?? [])]
  // dotnet run puts the launch profile over the environment; what the run profile chose goes over that again.
  const runEnv: NodeJS.ProcessEnv = { ...(start.env ?? process.env), ...launch.env, ...start.chosen }

  if (!prepared.active || !prepared.dll) {
    if (prepared.message) send(`! ${prepared.message}\n`)
    const fallback = ['run', '--no-build', '--project', project, ...(start.launchProfile ? ['--launch-profile', start.launchProfile] : []), ...(start.args?.length ? ['--', ...start.args] : [])]
    return spawnIn(target, 'run', session, 'dotnet', fallback, { cwd: start.cwd, env, prefix: start.prefix })
  }

  const traced = prepared.methods.filter((m) => m.emit).length
  send(`▶ views attached: ${traced} method${traced === 1 ? '' : 's'} traced\n`)
  post({ kind: 'methods', runId: session.runId, project: basename(project, '.csproj'), methods: prepared.methods })

  const hooks = [prepared.startupHook!, runEnv.DOTNET_STARTUP_HOOKS].filter(Boolean).join(delimiter)
  return spawnIn(target, 'run', session, 'dotnet', ['exec', prepared.dll, ...args], {
    cwd: start.cwd,
    prefix: start.prefix,
    env: {
      ...runEnv,
      DOTNET_STARTUP_HOOKS: hooks,
      IDE_PROBE_PORT: String(await probePort(target)),
      IDE_PROBE_CONFIG: prepared.config!,
      IDE_PROBE_PROJECT: basename(project, '.csproj')
    }
  })
}

// What dotnet run takes from Properties/launchSettings.json: the named profile, or the first that runs the
// project; its environment variables, its URLs and its arguments.
function launchSettings(project: string, name?: string): { env: Record<string, string>; args: string[] } {
  const file = join(dirname(project), 'Properties', 'launchSettings.json')
  if (!existsSync(file)) return { env: {}, args: [] }
  try {
    // launchSettings.json may have comments and trailing commas.
    const text = readFileSync(file, 'utf8').replace(/^\s*\/\/.*$/gm, '').replace(/,(\s*[}\]])/g, '$1')
    const profiles = (JSON.parse(text).profiles ?? {}) as Record<string, LaunchProfile>
    const profile = name ? profiles[name] : Object.values(profiles).find((p) => p.commandName === 'Project')
    if (!profile) return { env: {}, args: [] }
    const env: Record<string, string> = { ...profile.environmentVariables }
    if (profile.applicationUrl && !env.ASPNETCORE_URLS) env.ASPNETCORE_URLS = profile.applicationUrl
    return { env, args: splitArgs(profile.commandLineArgs ?? '') }
  } catch {
    return { env: {}, args: [] }
  }
}

interface LaunchProfile {
  commandName?: string
  commandLineArgs?: string
  applicationUrl?: string
  environmentVariables?: Record<string, string>
}

function splitArgs(text: string) {
  return [...text.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2])
}

let nextRun = 1

function begin(which: ProcessKind) {
  const session: Session = { procs: new Set(), stopped: false, runId: `run-${Date.now()}-${nextRun++}` }
  sessions.set(which, session)
  return session
}

function end(target: WebContents, which: ProcessKind, session: Session, code: number | null) {
  if (which === 'run') endRun(session.runId, code)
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
