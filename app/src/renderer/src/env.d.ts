import type { IdeBridge } from '../../shared/protocol'

declare global {
  interface Window {
    ide: IdeBridge
  }
}
