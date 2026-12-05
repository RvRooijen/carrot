import type { ViewInfo, ViewManifest, ViewTarget } from '../../../shared/protocol'
import type { EventKind, ViewEvent } from './router'

// One view in its iframe: sandboxed (scripts, nothing else), with the view API as `ide` (shared/view-api.d.ts)
// put in before the view's own scripts. The view subscribes and calls ready(); then it gets the events that match
// what it asked for, starting with those of the run that is going.

export type Zoom = 'overview' | 'detail'

interface Subscription {
  id: number
  kind: EventKind
  target?: ViewTarget
  options?: Record<string, unknown>
  filter?: { category?: string; minLevel?: string; within?: string; url?: string }
}

export interface ViewFrameEvents {
  // What it asked for, once it is loaded: saved as its manifest, traced from the next run.
  onReady(manifest: ViewManifest): void
  onReveal(target: ViewTarget & { find?: string }): void
  onError(message: string): void
}

const Levels = ['Trace', 'Debug', 'Information', 'Warning', 'Error', 'Critical']

export class ViewFrame {
  readonly element: HTMLIFrameElement
  private subscriptions: Subscription[] = []
  private ready = false
  private queue: [number, unknown][] = []
  private flushing: number | null = null
  private block = { width: 0, height: 0, zoom: 'detail' as Zoom }

  constructor(
    readonly view: ViewInfo,
    private readonly events: ViewFrameEvents
  ) {
    this.element = document.createElement('iframe')
    this.element.className = 'view-frame'
    this.element.setAttribute('sandbox', 'allow-scripts')
    window.addEventListener('message', this.onMessage)
  }

  // Loads (or reloads) the view at a size.
  load(width: number, height: number, zoom: Zoom) {
    this.block = { width, height, zoom }
    this.ready = false
    this.subscriptions = []
    this.element.srcdoc = withBridge(this.view.html, this.block)
  }

  resize(width: number, height: number, zoom: Zoom) {
    if (width === this.block.width && height === this.block.height && zoom === this.block.zoom) return
    this.block = { width, height, zoom }
    this.element.contentWindow?.postMessage({ ide: 'block', block: this.block }, '*')
  }

  dispose() {
    window.removeEventListener('message', this.onMessage)
    if (this.flushing !== null) clearTimeout(this.flushing)
    this.element.remove()
  }

  deliver(events: ViewEvent[]) {
    if (!this.ready) return
    for (const event of events) {
      for (const subscription of this.subscriptions) {
        if (matches(subscription, event)) this.queue.push([subscription.id, event.data])
      }
    }
    if (this.queue.length && this.flushing === null) this.flushing = window.setTimeout(this.flush, 30)
  }

  private flush = () => {
    this.flushing = null
    const items = this.queue
    this.queue = []
    this.element.contentWindow?.postMessage({ ide: 'events', items }, '*')
  }

  private onMessage = (e: MessageEvent) => {
    if (e.source !== this.element.contentWindow || !e.data?.ide) return
    const message = e.data
    if (message.ide === 'ready') {
      this.subscriptions = message.subs as Subscription[]
      this.ready = true
      this.events.onReady(manifest(this.view.type, this.subscriptions))
    } else if (message.ide === 'reveal' && message.target?.type) {
      this.events.onReveal(message.target)
    } else if (message.ide === 'error') {
      this.events.onError(String(message.message))
    }
  }
}

function manifest(type: string, subscriptions: Subscription[]): ViewManifest {
  const traces = subscriptions
    .filter((s) => s.kind === 'trace' && s.target?.type && s.target.member)
    .map((s) => ({ type: s.target!.type, member: s.target!.member, options: s.options ?? {} }))
  const within = [...new Set(subscriptions.map((s) => s.filter?.within).filter((w): w is string => !!w))]
  return { type, traces, within }
}

const normal = (name: string) => name.replace(/[+/]/g, '.')

function matches(subscription: Subscription, event: ViewEvent): boolean {
  if (subscription.kind !== event.kind) return false
  const filter = subscription.filter ?? {}

  if (filter.within) {
    const within = normal(filter.within)
    if (!event.scopes.some((m) => normal(m.type) === within || `${normal(m.type)}.${m.member}` === within)) return false
  }

  switch (event.kind) {
    case 'trace':
      return !!event.method && !!subscription.target
        && normal(event.method.type) === normal(subscription.target.type)
        && event.method.member === subscription.target.member
    case 'logs': {
      const category = String(event.data.category ?? '')
      if (filter.category && !category.startsWith(filter.category)) return false
      if (filter.minLevel && Levels.indexOf(String(event.data.level)) < Levels.indexOf(filter.minLevel)) return false
      return true
    }
    case 'http':
      return !filter.url || String(event.data.url ?? '').includes(filter.url)
    default:
      return true
  }
}

// The view API inside the iframe. It only talks to the canvas through postMessage.
const bridge = (block: { width: number; height: number; zoom: Zoom }) => `<script>
(() => {
  const subs = [];
  const handlers = new Map();
  const resized = [];
  let nextId = 1;
  let readyCalled = false;
  const block = Object.assign(${JSON.stringify(block)}, { onResize(cb) { resized.push(cb); } });
  const sub = (kind, extra, cb) => {
    if (typeof cb !== 'function') return;
    const id = nextId++;
    handlers.set(id, cb);
    subs.push(Object.assign({ id, kind }, extra));
  };
  window.ide = {
    ready() {
      if (readyCalled) return;
      readyCalled = true;
      parent.postMessage({ ide: 'ready', subs: JSON.parse(JSON.stringify(subs)) }, '*');
    },
    run(cb) { sub('run', {}, cb); },
    output(cb) { sub('output', {}, cb); },
    logs(filter, cb) { sub('logs', { filter: filter || {} }, cb); },
    exceptions(filter, cb) { sub('exceptions', { filter: filter || {} }, cb); },
    http(filter, cb) { sub('http', { filter: filter || {} }, cb); },
    trace(target, options, cb) {
      if (typeof options === 'function') { cb = options; options = {}; }
      sub('trace', { target: { type: target && target.type, member: target && target.member }, options: options || {} }, cb);
    },
    reveal(target) { parent.postMessage({ ide: 'reveal', target: JSON.parse(JSON.stringify(target || {})) }, '*'); },
    block,
  };
  addEventListener('message', (e) => {
    const m = e.data;
    if (!m || !m.ide) return;
    if (m.ide === 'events') {
      for (const [id, data] of m.items) {
        const handler = handlers.get(id);
        if (handler) try { handler(data); } catch (err) { console.error(err); parent.postMessage({ ide: 'error', message: String(err && err.message || err) }, '*'); }
      }
    } else if (m.ide === 'block') {
      Object.assign(block, m.block);
      for (const cb of resized) try { cb(); } catch (err) { console.error(err); }
    }
  });
  addEventListener('error', (e) => parent.postMessage({ ide: 'error', message: String(e.message) }, '*'));
})();
</script>`

function withBridge(html: string, block: { width: number; height: number; zoom: Zoom }) {
  const script = bridge(block)
  const head = /<head[^>]*>/i.exec(html)
  if (head) return html.slice(0, head.index + head[0].length) + script + html.slice(head.index + head[0].length)
  const doctype = /<!doctype[^>]*>/i.exec(html)
  if (doctype) return html.slice(0, doctype.index + doctype[0].length) + script + html.slice(doctype.index + doctype[0].length)
  return script + html
}
