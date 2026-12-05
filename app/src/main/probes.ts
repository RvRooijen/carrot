import { createServer, type Server, type Socket } from 'node:net'
import type { WebContents } from 'electron'
import type { ProbeMessage, ProbeRawEvent } from '../shared/protocol'

// The running programs report to the IDE here: Ide.Probe, their startup hook, connects over TCP on this machine
// and writes one JSON event per line. Events go to the window in batches, tagged with the run and the process
// (source) they came from; the canvas routes them to the views.

let server: Server | null = null
let port = 0
let target: WebContents | null = null
let nextSource = 1
let runId = ''

let pending: ProbeMessage[] = []
let flushing: NodeJS.Timeout | null = null

export async function probePort(window: WebContents): Promise<number> {
  target = window
  if (server) return port
  server = createServer(accept)
  await new Promise<void>((resolve, reject) => {
    server!.once('error', reject)
    server!.listen(0, '127.0.0.1', () => resolve())
  })
  const address = server.address()
  port = typeof address === 'object' && address ? address.port : 0
  return port
}

export function beginRun(window: WebContents, id: string, profile: string) {
  target = window
  runId = id
  post({ kind: 'run', phase: 'start', runId: id, profile, wall: Date.now() })
}

export function endRun(id: string, exitCode: number | null) {
  post({ kind: 'run', phase: 'exit', runId: id, exitCode, wall: Date.now() })
}

export function post(message: ProbeMessage) {
  pending.push(message)
  if (!flushing) flushing = setTimeout(flush, 40)
}

function flush() {
  flushing = null
  const batch = pending
  pending = []
  if (target && !target.isDestroyed() && batch.length) target.send('probe:messages', batch)
}

function accept(socket: Socket) {
  const source = nextSource++
  const run = runId
  let project = ''
  let buffer = ''
  let events: ProbeRawEvent[] = []

  socket.setEncoding('utf8')
  socket.on('data', (chunk: string) => {
    buffer += chunk
    const lines = buffer.split('\n')
    buffer = lines.pop()!
    for (const line of lines) {
      if (!line) continue
      try {
        const event = JSON.parse(line) as ProbeRawEvent
        if (event.k === 'hello') project = String(event.project ?? '')
        else events.push(event)
      } catch {
        // A line that is not JSON is not an event.
      }
    }
    if (events.length) {
      post({ kind: 'events', runId: run, source, project, events })
      events = []
    }
  })
  socket.on('error', () => socket.destroy())
}
