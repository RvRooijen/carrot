import type { RpcMethod, RpcParams, RpcResult } from '../../shared/protocol'

export function rpc<M extends RpcMethod>(method: M, params: RpcParams<M>): Promise<RpcResult<M>> {
  return window.ide.rpc(method, params)
}
