# IDE

Zie [IDEA.md](IDEA.md) voor het idee.

## Opzet

- `app/` Electron + Vite + TypeScript, editor is Monaco.
- `server/` .NET 10 proces met Roslyn (MSBuildWorkspace). Praat JSON-RPC over stdio met de Electron main process.
- `probe/` Ide.Probe: gaat als startup hook mee in het programma dat je runt als er views zijn, en stuurt over TCP naar de IDE wat het doet.
- `sample/` klein C# project om mee te testen.

De server houdt de solution in memory bij terwijl je typt, de disk wordt alleen bij Ctrl+S geschreven.

### Server

`App.cs` is het entry point: daar worden alle services in de DI container gezet. Elke class die `IRpcEndpoint` implementeert onder `Rpc/Endpoints` is een RPC target; de public methods zijn het protocol (camelCase aan de app-kant). De DTO's staan in `Rpc/Protocol.cs` en hebben hun tegenhanger in `app/src/shared/protocol.ts`.

- `Workspace/` de open solution, files buiten Roslyn, en wat er onder de cursor staat.
- `Actions/` de Alt+Enter acties, elk een `ISymbolAction` in DI.
- `Generate/` het Alt+Insert menu en Generate Method.
- `Refactoring/` refactors die alleen Roslyn gebruiken, zoals Extract method.
- `Navigation/` go to definition en find usages.
- `Triggers/` dingen die je typt en die Roslyn uitbreidt, zoals `///`. Elke trigger is een `ITypingTrigger` in DI; de app herkent het typen in `commands/typingTriggers.ts`.
- `Implementation/` een method body laten schrijven door Claude.
- `Claude/` `claude -p` aanroepen.
- `Search/`, `Problems/` Ctrl+T en de diagnostics.
- `RunProfiles/` Claude laten uitzoeken hoe projecten lokaal gestart worden.
- `Roslyn/` losse helpers: contracts van types, formatting.
- `Views/` de views op het canvas: opslag in `.ide/views`, controleren tegen de code, renames die meegaan, en Claude die een view maakt of bijwerkt.
- `Probes/` een run klaarmaken voor de views: de build gekopieerd naar `.ide/run/<project>`, met de gevolgde methods herschreven (Mono.Cecil).

### App

`app/src/renderer/src/main.ts` koppelt de modules aan elkaar. `canvas/` is het canvas met de views: `router.ts` maakt van wat de programma's melden de events van de view API, `viewFrame.ts` draait een view in een iframe met die API erin, `canvas.ts` is de kaart zelf en `viewPage.ts` één view in een eigen tab. Tabs die geen file zijn (canvas, view) staan in `pages.ts`. `documents.ts` houdt bij welke file actief is en synct tekst naar de server, `workspace.ts` opent een solution, `commands/` heeft de keybindings en code actions, en `ui/` de losse onderdelen zoals tabs, explorer en dialogs.

## Draaien

```
cd app
npm install
npm run dev
```

`npm run dev` bouwt eerst de server. Open via "Open project..." in het menu een `.slnx`, `.sln` of `.csproj`, bijvoorbeeld uit `sample/`.

## Tests

```
dotnet test server.Tests
```

De tests draaien op een solution in memory (geen MSBuild, geen Claude) en dekken wat Roslyn doet (en het herschrijven van methods voor de views, tegen de echte Ide.Probe): Extract method, Safe delete, completion, signature help, hover, kleuren, `///`, implementaties bij go to definition, Create dependency (wat het herkent en waar de registratie komt), types valideren, de diff in previews en formatteren in de stijl van de file.

## Run profiles

Naast losse projecten kun je run profiles maken via "New profile..." onderin de run-dropdown; het potloodje naast een profile bewerkt het. Een profile staat in `.ide/run-profiles.json` naast de solution en is bedoeld om te committen. Je kiest de projecten, "Analyze project" leest de solution door met alleen read tools en geeft de keuzes die hij vond (environment, launch profiles, docker services, migrations, env file, ...) met een voorstel ingevuld. Daarna schrijft "Configure steps" de stappen op basis van je keuzes en ga je naar de tweede pagina van de dialog, met de steps en de try run. Komt een try run niet op of vraagt Claude iets, dan gaat de dialog vanzelf terug naar de options, met kort waarom. Command-stappen moeten slagen voordat de volgende start, project-stappen blijven draaien. Secrets horen in de env file, niet in het profile.

Elk project in een profile heeft een `ready`: een regex voor de regel die het print als het draait ("Now listening on" voor een API). Kan Claude die niet uit de code halen, dan vraagt hij het bij de options. "Try run" draait het profile zoals het in de dialog staat één keer, tot alle projecten ready zijn, een stap faalt of een project stopt, of na drie minuten, en stopt dan alles. Claude kijkt naar de output: komt het niet op, dan staan de issues bovenaan de options en zijn zijn vragen gemarkeerde options; daarna weer Configure steps, dat meeneemt wat de run liet zien. Een nieuw profile kan pas opgeslagen worden als de steps zoals ze er staan een keer zijn opgekomen; tot die tijd staat Try run op de plek van Save. Bij een bestaand profile staan ze naast elkaar.

## Canvas en views

Alt+5 (of Canvas in de toolbar) opent een tab met de run als één groot canvas: de projecten als blokken, ingedeeld naar wie wie gebruikt, met lijnen die oplichten als een aanroep van het ene project in het andere gaat. Een projectblok telt wat zijn proces doet (calls, logs, warnings, exceptions, HTTP).

Op een class geeft Alt+Enter "Create view...": Claude leest de class en wat hij raakt (alleen lezen) en maakt één keer een view, een HTML-pagina die laat zien wat juist deze class doet terwijl het programma draait. Die staat in het blok van de class op het canvas. Uitgezoomd toont hij een overzicht, ingezoomd het detail. Een view verandert nooit code.

In de explorer heeft een `.cs` file in het context menu "Open view" en "Create view", met een submenu per class in die file. Open view zet de view los in een eigen tab, op de volle grootte. Create view opent die tab meteen: zolang Claude bezig is staat daar wat hij doet (met Cancel), daarna de view, of waarom het niet lukte (met Retry).

Een view krijgt alleen de API uit `app/src/shared/view-api.d.ts`: run, output, logs, exceptions, HTTP en `trace`, een breakpoint dat niet stopt (enter en exit van een method met argumenten, resultaat of exception). Wat een view volgt wordt vastgelegd als hij laadt, in `.ide/views/<Type>.json` naast `<Type>.html`; die zijn bedoeld om te committen.

Hoe een run de views bereikt, zonder dat je code verandert:

- Zijn er views, dan start de IDE een project niet met `dotnet run`, maar bouwt het, en kopieert de server de build naar `.ide/run/<project>` (die map negeert zichzelf in git).
- In die kopie worden de gevolgde methods herschreven: de body gaat naar een private `Naam__ide`, en de method zelf meldt zich bij Ide.Probe en roept die aan. Je eigen `bin` blijft zoals hij is.
- De kopie start met Ide.Probe als startup hook, met wat `dotnet run` uit `launchSettings.json` haalt (environment, URLs, argumenten). Ide.Probe stuurt de methods, de logs (via de EventSource-logger die elke standaard host heeft), alle exceptions (ook ingeslikte) en uitgaand HTTP.

Verandert de class, dan ziet Roslyn welke gevolgde methods er niet meer zijn: de view krijgt "outdated" en een knop "Update view". Een rename met Ctrl+R R neemt de namen in de views mee.

Nog niet: generic methods en methods van generic types volgen, constructors en property accessors, response bodies van HTTP, en classes zonder view op het canvas.

## Shortcuts

- Alt+Enter: acties voor het symbol onder de cursor, met een selectie Extract method, en op een naam die nog niet bestaat (`_exporterFactory.Create(...)`) Create dependency
  - Op een type: Move to file, en als nog niets het gebruikt Propose integration. Claude zoekt dan in de hele solution waar het thuishoort en past die code aan, ook als dat structureel is (static weg, injectie, registratie). Roslyn compileert het resultaat; nieuwe errors gaan één keer terug naar Claude, en je krijgt de preview.
- Alt+Insert: Generate, iets toevoegen aan de class waar de cursor in staat
- Ctrl+T: zoeken naar files, types en members; Tab vult de naam aan, `naam:12` gaat naar regel 12
- F12 / Ctrl+klik: naar de definitie; buiten de solution de echte source via SourceLink (read-only)
- Shift+F12: usages zoeken
- Ctrl+Shift+F: zoeken in alle files (Aa, hele woorden, regex)
- Ctrl+R M: extract method op de selectie
- Ctrl+R R: rename, overal in de solution en de file mee als het type zo heet
- Ctrl+R D: safe delete, met in de preview wat het nog gebruikt
- Tab na een afkorting: live template (`prop`, `propg`, `field`, `ctor`, `method`, `if`, `else`, `foreach`, `for`, `while`, `try`, `using`, `cw`); staan ook in de completion-lijst
- Ctrl+- / Ctrl+Shift+-: terug en weer vooruit naar waar je was (ook de muisknoppen)
- Ctrl+Shift+B: solution builden
- Shift+F10: geselecteerde run configuratie starten
- Ctrl+F2: stoppen
- Alt+4: Run panel
- Alt+5: canvas met de run en de views
- Alt+6: Problems panel
- Ctrl+F4: tab sluiten
- Ctrl+S: opslaan
- Ctrl+Shift+S: alles opslaan
