# IDE

Zie [IDEA.md](IDEA.md) voor het idee.

## Opzet

- `app/` Electron + Vite + TypeScript, editor is Monaco.
- `server/` .NET 10 proces met Roslyn (MSBuildWorkspace). Praat JSON-RPC over stdio met de Electron main process.
- `sample/` klein C# project om mee te testen.

De server houdt de solution in memory bij terwijl je typt, de disk wordt alleen bij Ctrl+S geschreven. Symbol lookup en de lijst met acties komen uit Roslyn, de acties staan in `server/Actions/ActionRegistry.cs`.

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
- Alt+6: Problems panel
- Ctrl+F4: tab sluiten
- Ctrl+S: opslaan
