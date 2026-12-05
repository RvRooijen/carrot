import type { ProbeMessage, ProbeMethod, ProbeRawEvent } from '../../../shared/protocol'

// The run as the views see it: what the programs report (main process, probe:messages), turned into the events
// of the view API (shared/view-api.d.ts). Times are ms since the run started; call ids are unique over all the
// processes of the run. The events of the run that is going are kept, so a view that loads late gets them too.

export type EventKind = 'run' | 'output' | 'logs' | 'exceptions' | 'http' | 'trace'

export interface ViewEvent {
  kind: EventKind
  data: Record<string, unknown>
  project: string | null
  // trace: the traced method.
  method?: ProbeMethod
  // The traced (or `within`) methods of the calls it happened inside of.
  scopes: ProbeMethod[]
}

export type RunState =
  | { state: 'none' }
  | { state: 'running'; runId: string; profile: string; events: number }
  | { state: 'exited'; runId: string; profile: string; events: number; exitCode: number | null }

const MaxKept = 20_000

let run: RunState = { state: 'none' }
let runStart = Date.now()
const methods = new Map<string, ProbeMethod>()
const urls = new Map<string, string>()
let kept: ViewEvent[] = []

const listeners = new Set<(events: ViewEvent[]) => void>()
const stateListeners = new Set<(state: RunState) => void>()

export function initRouter() {
  window.ide.onProbeMessages(receive)
  window.ide.onProcessOutput((kind, text) => {
    if (kind === 'run' && run.state === 'running') emit(outputEvents(text))
  })
}

export function onEvents(listener: (events: ViewEvent[]) => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function onRunState(listener: (state: RunState) => void) {
  stateListeners.add(listener)
  listener(run)
  return () => stateListeners.delete(listener)
}

export function runState() {
  return run
}

// What happened in the run that is going (or the last one), for a view that just loaded.
export function keptEvents() {
  return kept
}

export function methodsOfRun() {
  return [...methods.values()]
}

function receive(messages: ProbeMessage[]) {
  const events: ViewEvent[] = []
  for (const message of messages) {
    if (message.kind === 'run' && message.phase === 'start') {
      run = { state: 'running', runId: message.runId, profile: message.profile, events: 0 }
      runStart = message.wall
      methods.clear()
      urls.clear()
      kept = []
      events.push({ kind: 'run', data: { phase: 'start', runId: message.runId, profile: message.profile, t: 0 }, project: null, scopes: [] })
      notifyState()
    } else if (message.kind === 'run' && message.phase === 'exit') {
      if (run.state !== 'running' || run.runId !== message.runId) continue
      events.push({
        kind: 'run',
        data: { phase: 'exit', runId: message.runId, profile: run.profile, t: message.wall - runStart, exitCode: message.exitCode ?? undefined },
        project: null,
        scopes: []
      })
      run = { ...run, state: 'exited', exitCode: message.exitCode }
      notifyState()
    } else if (message.kind === 'methods') {
      if (run.state === 'none' || message.runId !== run.runId) continue
      for (const method of message.methods) methods.set(key(message.project, method.id), method)
    } else if (message.kind === 'events') {
      if (run.state === 'none' || message.runId !== run.runId) continue
      for (const raw of message.events) {
        const event = convert(raw, message.source, message.project)
        if (event) events.push(event)
      }
    }
  }
  emit(events)
}

function emit(events: ViewEvent[]) {
  if (!events.length) return
  kept.push(...events)
  if (kept.length > MaxKept) kept = kept.slice(kept.length - MaxKept)
  if (run.state !== 'none') run.events += events.filter((e) => e.kind !== 'output').length
  for (const listener of listeners) listener(events)
}

function notifyState() {
  for (const listener of stateListeners) listener(run)
}

const key = (project: string, id: number) => `${project}:${id}`

function convert(raw: ProbeRawEvent, source: number, project: string): ViewEvent | null {
  if (run.state === 'none') return null
  const base: Record<string, unknown> = {
    t: Math.round((raw.t - runStart) * 100) / 100,
    runId: run.runId
  }
  if (raw.p !== undefined) base.parentId = `${source}.${raw.p}`
  const scopes = (raw.s ?? []).map((id) => methods.get(key(project, id))).filter((m): m is ProbeMethod => !!m)

  switch (raw.k) {
    case 'trace': {
      const method = methods.get(key(project, Number(raw.m)))
      if (!method) return null
      const data: Record<string, unknown> = { ...base, phase: raw.ph, callId: `${source}.${raw.c}` }
      for (const field of ['dropped', 'args', 'self', 'statics', 'result', 'error', 'cancelled']) {
        if (field in raw) data[field] = raw[field]
      }
      return { kind: 'trace', data, project, method, scopes }
    }
    case 'log':
      return {
        kind: 'logs',
        data: { ...base, level: raw.level, category: raw.category, template: raw.template, values: raw.values ?? {}, message: raw.message },
        project,
        scopes
      }
    case 'exception':
      return { kind: 'exceptions', data: { ...base, type: raw.type, message: raw.message, at: raw.at }, project, scopes }
    case 'http': {
      const requestId = `${source}.${raw.id}`
      if (typeof raw.url === 'string') urls.set(requestId, raw.url)
      const data: Record<string, unknown> = { ...base, phase: raw.ph, requestId, url: raw.url ?? urls.get(requestId) }
      for (const field of ['method', 'status', 'headers', 'body', 'message']) {
        if (field in raw) data[field] = raw[field]
      }
      return { kind: 'http', data, project, scopes }
    }
    default:
      return null
  }
}

// The run panel's text, a line at a time: "[step] text" when a profile runs several processes.
let partial = ''

function outputEvents(text: string): ViewEvent[] {
  if (run.state === 'none') return []
  const lines = (partial + text).split('\n')
  partial = lines.pop()!
  const t = Date.now() - runStart
  return lines.map((line) => ({
    kind: 'output' as const,
    data: { t, runId: run.state === 'none' ? '' : run.runId, stream: 'stdout', text: line.replace(/\x1b\[[0-9;]*m/g, '') },
    project: /^\[([^\]]+)\] /.exec(line)?.[1] ?? null,
    scopes: []
  }))
}
