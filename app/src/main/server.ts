import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { app } from 'electron'
import {
  createMessageConnection,
  ParameterStructures,
  StreamMessageReader,
  StreamMessageWriter
} from 'vscode-jsonrpc/node'

export type Server = ReturnType<typeof startServer>

// onNotification gets what the server pushes on its own, like progress of slow work.
export function startServer(onNotification: (method: string, params: unknown) => void) {
  const dll =
    process.env.IDE_SERVER_DLL ??
    join(app.getAppPath(), '..', 'server', 'bin', 'Debug', 'net10.0', 'Ide.Server.dll')

  const proc = spawn('dotnet', [dll], { stdio: ['pipe', 'pipe', 'pipe'] })
  proc.stderr.on('data', (chunk) => process.stderr.write(`[server] ${chunk}`))
  proc.on('exit', (code) => console.log(`[server] exited with ${code}`))

  const connection = createMessageConnection(
    new StreamMessageReader(proc.stdout),
    new StreamMessageWriter(proc.stdin)
  )
  connection.onNotification('progress', (params: unknown) => onNotification('progress', params))
  connection.listen()

  return {
    // Server methods take a single DTO, so send it as the one positional argument.
    request: (method: string, params: unknown) =>
      connection.sendRequest(method, ParameterStructures.byPosition, params),
    dispose: () => {
      connection.dispose()
      proc.kill()
    }
  }
}
