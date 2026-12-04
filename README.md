# IDE

Zie [IDEA.md](IDEA.md) voor het idee.

## Opzet

- `app/` Electron + Vite + TypeScript, editor is Monaco.
- `server/` .NET 10 proces met Roslyn (MSBuildWorkspace). Praat JSON-RPC over stdio met de Electron main process.
- `sample/` klein C# project om mee te testen.

De server houdt de solution in memory bij terwijl je typt, de disk wordt alleen bij Ctrl+S geschreven.

### Server

`App.cs` is het entry point: daar worden alle services in de DI container gezet. Elke class die `IRpcEndpoint` implementeert onder `Rpc/Endpoints` is een RPC target; de public methods zijn het protocol (camelCase aan de app-kant). De DTO's staan in `Rpc/Protocol.cs` en hebben hun tegenhanger in `app/src/shared/protocol.ts`.

- `Workspace/` de open solution, files buiten Roslyn, en wat er onder de cursor staat.
- `Actions/` de Alt+Enter acties, elk een `ISymbolAction` in DI.
- `Generate/` het Alt+Insert menu en Generate Method.
- `Implementation/` een method body laten schrijven door Claude.
- `Claude/` `claude -p` aanroepen.
- `Search/`, `Problems/` Ctrl+T en de diagnostics.
- `Roslyn/` losse helpers: contracts van types, formatting.

### App

`app/src/renderer/src/main.ts` koppelt de modules aan elkaar. `documents.ts` houdt bij welke file actief is en synct tekst naar de server, `workspace.ts` opent een solution, `commands/` heeft de keybindings en code actions, en `ui/` de losse onderdelen zoals tabs, explorer en dialogs.

## Draaien

```
cd app
npm install
npm run dev
```

`npm run dev` bouwt eerst de server. Open een map met een `.slnx`, `.sln` of `.csproj`, bijvoorbeeld `sample/`.

## Shortcuts

- Alt+Enter: acties voor het symbol onder de cursor
- Alt+Insert: Generate, iets toevoegen aan de class waar de cursor in staat
- Ctrl+T: zoeken naar files, types en members
- Ctrl+Shift+B: solution builden
- Shift+F10: geselecteerde run configuratie starten
- Ctrl+F2: stoppen
- Alt+4: Run panel
- Alt+6: Problems panel
- Ctrl+F4: tab sluiten
- Ctrl+S: opslaan
