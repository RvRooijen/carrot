// The API the IDE gives a view: a page made for one class, shown in that class's block on the canvas, that
// reacts live to every run. Fixed: a view uses it, it does not extend it. There is nothing else from the IDE
// (no fetch to the program, no other globals).
//
// The traces and `within` filters a view asks for are recorded when it calls ready(); the IDE rewrites those
// methods in its copy of the build, so they take effect from the next run on.

type Target = { type: string; member: string } // full type name ("Namespace.Type") and member name
type Within = string // "Namespace.Type" or "Namespace.Type.Member"
// t: ms since the run started. parentId: callId of the nearest traced call in the same async flow.
type Base = { t: number; runId: string; parentId?: string }

// A value cut short in a snapshot: a string, a list or a byte[].
type Truncated = { truncated: true; kind: 'string' | 'list' | 'bytes'; length: number; head?: unknown }

// string[]: only these argument names; count: only lengths.
type Capture = 'all' | 'none' | 'count' | string[]

declare const ide: {
  /** Call once, after subscribing. Events of a run that is already going are replayed. */
  ready(): void

  run(cb: (e: { phase: 'start' | 'exit'; runId: string; profile: string; t: number; exitCode?: number }) => void): void
  output(cb: (e: Base & { stream: 'stdout' | 'stderr'; text: string }) => void): void
  logs(
    filter: { category?: string; minLevel?: string; within?: Within },
    cb: (e: Base & { level: string; category: string; template: string; values: Record<string, unknown>; message: string }) => void
  ): void
  /** First-chance: swallowed exceptions too. */
  exceptions(filter: { within?: Within }, cb: (e: Base & { type: string; message: string; at?: Target }) => void): void
  /** Outgoing HTTP. A body comes as phase "body" (request bodies that were in memory); secrets are masked. */
  http(
    filter: { within?: Within; url?: string },
    cb: (
      e: Base & {
        phase: 'request' | 'response' | 'body' | 'error'
        requestId: string
        method?: string
        url?: string
        status?: number
        headers?: Record<string, string>
        body?: string
        message?: string
      }
    ) => void
  ): void
  /** A breakpoint that does not stop. Exit of an async method comes when its Task completes.
      Values are JSON snapshots with C# names; JsonNode as JSON, tuples as { Item1, Item2 }, cut short as Truncated. */
  trace(
    target: Target,
    options: {
      args?: Capture
      result?: 'value' | 'count' | 'none'
      self?: string[] // fields of this
      statics?: string[] // static fields of the type
      maxString?: number
      maxItems?: number
      perSecond?: number // above this, calls are left out and counted in `dropped`
    },
    cb: (
      e: Base & {
        phase: 'enter' | 'exit'
        callId: string
        dropped?: number
        args?: Record<string, unknown>
        self?: Record<string, unknown>
        statics?: Record<string, unknown>
        result?: unknown
        error?: { type: string; message: string }
        cancelled?: boolean
      }
    ) => void
  ): void

  /** Jump the editor to a member; `find` picks the first line in it containing that text. */
  reveal(target: Target & { find?: string }): void
  /** The block on the canvas this view is in. */
  block: { width: number; height: number; zoom: 'overview' | 'detail'; onResize(cb: () => void): void }
}
