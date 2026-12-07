import { execFile, spawn } from 'node:child_process'
import { join } from 'node:path'
import { app, dialog, shell } from 'electron'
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
    (app.isPackaged
      ? join(process.resourcesPath, 'server', 'Ide.Server.dll')
      : join(app.getAppPath(), '..', 'server', 'bin', 'Debug', 'net10.0', 'Ide.Server.dll'))

  const proc = spawn('dotnet', [dll], { stdio: ['pipe', 'pipe', 'pipe'] })
  proc.stderr.on('data', (chunk) => process.stderr.write(`[server] ${chunk}`))
  proc.on('error', (error) => console.error(`[server] ${error.message}`))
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

// The server runs on the .NET that is installed, and needs the SDK to load projects.
export function checkSdk() {
  execFile('dotnet', ['--list-sdks'], async (error, stdout) => {
    if (!error && /^10\./m.test(stdout)) return
    const { response } = await dialog.showMessageBox({
      type: 'error',
      message: 'Carrot needs the .NET 10 SDK',
      detail: 'Install it and start Carrot again.',
      buttons: ['Download', 'Close'],
      cancelId: 1,
      noLink: true
    })
    if (response === 0) shell.openExternal('https://dotnet.microsoft.com/download/dotnet/10.0')
  })
}
