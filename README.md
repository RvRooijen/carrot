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
- `Refactoring/` refactors die alleen Roslyn gebruiken, zoals Extract method.
- `Navigation/` go to definition en find usages.
- `Triggers/` dingen die je typt en die Roslyn uitbreidt, zoals `///`. Elke trigger is een `ITypingTrigger` in DI; de app herkent het typen in `commands/typingTriggers.ts`.
- `Implementation/` een method body laten schrijven door Claude.
- `Claude/` `claude -p` aanroepen.
- `Styles/` welke stylesheets bij een markup file horen, en welke elementen met classes het project gebruikt, en navigeren tussen een class en zijn regels.
- `Search/`, `Problems/` Ctrl+T en de diagnostics.
- `Packages/` de NuGet packages van de projecten: wat erin staat komt uit de project files (en `Directory.Packages.props`), zoeken en versies van nuget.org. Installeren, verwijderen en restore start de app zelf.
- `RunProfiles/` Claude laten uitzoeken hoe projecten lokaal gestart worden.
- `Roslyn/` losse helpers: contracts van types, formatting.

### App

`app/src/renderer/src/main.ts` koppelt de modules aan elkaar. `documents.ts` houdt bij welke file actief is en synct tekst naar de server, `workspace.ts` opent een solution, `commands/` heeft de keybindings en code actions, en `ui/` de losse onderdelen zoals tabs, explorer en dialogs.

De tabs zitten in groepen, elk met een eigen editor (`ui/tabs.ts`). Een tab sleep je binnen zijn balk, naar een andere groep, naar de rand van een groep om te splitsen, of het venster uit naar een eigen venster; het menu op een tab kan dat ook. `layout.ts` rekent uit waar de groepen van een venster staan. Sluit je een los venster, dan gaan de tabs terug naar het hoofdvenster. Alles komt per workspace terug na een herstart.

De losse vensters komen uit `window.open` (`windows.ts`) en draaien op hetzelfde script als het hoofdvenster, dus ze delen de models en de rest van de state. `editor` uit `editor.ts` is de editor waar je in zit. Wat je op een editor of venster registreert gaat via `onEditor` en `onWindow`, want er kunnen er meer bij komen, en een popup hoort in `activeWindow()`.

De Preview-tab laat de pagina zien van de `.razor`, `.cshtml`, `.html` of `.css` waar je het laatst in zat (`ui/previewTab.ts`). Hij komt vanzelf bij zo'n file en blijft weg als je hem sluit; Alt+P of het icoontje rechtsboven in de file gaat erheen, en Alt+P ook weer terug. Er draait niets voor: `razorHtml.ts` laat de code weg, een `@Naam` staat er als tekst, een `@foreach` één keer, en van een `@if` met een `else` of een `@switch` één tak: bij een `@if` de laatste, of die waar de cursor het laatst in stond. Loopt een `@foreach` over een lijst die in de `@code` of de `.razor.cs` uitgeschreven staat, zoals `Items = [new("🌳", "Objectenboom", null), ...]`, dan staat hij er per item met de waarden van dat item, en een `@if` over het item kiest de tak die daarvoor klopt (`codeLists.ts`). Eigen components vult `components.ts` in met hun eigen markup; een component uit een library zonder inhoud is een blok met zijn naam. In een layout staat op de plek van `@Body` de pagina waar je het laatst in zat, of anders de eerste die de layout gebruikt. Wat over de hele pagina ligt, zoals een modal, staat er alleen als de cursor erin staat. Rechtsboven kies je een aspect ratio of schermformaat, zoomen gaat met de knoppen of Ctrl+scroll, en slepen met de middelste muisknop. Het element waar de cursor stond is omlijnd, klikken in de preview gaat naar de tag, en met rechts kies je tussen de tag en de CSS-regels van dat element. Bij een stylesheet is het de pagina die hem gebruikt, met de elementen van de selector omlijnd.

De NuGet-tab (`ui/nugetTab.ts`) komt met rechts op de solution of een project, onder Manage NuGet packages. Zonder zoekterm staan de packages van de projecten er, met de nieuwere versie die er is; met een zoekterm wat nuget.org heeft. Rechts kies je een versie en installeer, wijzig of verwijder je het package per project. Restore doet `dotnet restore` op het gekozen project of de hele solution. De uitvoer van `dotnet` staat in het Build-paneel (`main/processes.ts` start het, zoals een build). Daarna wordt alles opgeslagen en de solution opnieuw geladen. Feeds uit een eigen `nuget.config` worden niet doorzocht.

Git gaat via de `git` die je zelf hebt, met je eigen config en inlog (`main/git.ts`). `git.ts` houdt bij wat er gewijzigd is en op welke branch je zit; dat wordt opnieuw gelezen als je opslaat, terugkomt in het venster of zelf iets met git doet. Een gewijzigde file heeft een kleur in de explorer, en in de marge van de editor staat een streepje naast wat anders is dan in de laatste commit (`commands/gitGutter.ts`); een klik daarop laat zien wat er stond en zet het terug. Alt+B zet blame voor de regelnummers. De branch staat onderin: daar wissel je, maak je een branch, merge je, en doe je fetch, pull en push, met de uitvoer in het Build-paneel.

De Git-tab (`ui/gitTab.ts`, Alt+0) heeft drie delen. Changes: de gewijzigde files met een vinkje, en van de gekozen file de diff met een vinkje per blok; een commit is wat aangevinkt is. De files staan als lijst of in hun mappen, met de pijltjes ga je van de ene naar de andere, Spatie zet het vinkje en Enter opent de file. De index zie je nergens: die wordt bij een commit opnieuw gemaakt van de vinkjes, dus wat je in een terminal gestaged had telt niet. Een nieuwe file staat de eerste keer uit. Een file of een blok zet je er ook terug, en Amend past de laatste commit aan. Een file met een conflict laat per conflict beide kanten zien, om er een van te nemen of allebei. Een diff staat onder elkaar of, met Side by side, als voor en na naast elkaar. History: de commits van de repository of van één file (Alt+H, of met rechts op een file), met per commit wat erin veranderde. Stashes: wijzigingen opzij zetten en terughalen. Voor elke git-actie wordt alles opgeslagen, en daarna leest de app de files die git veranderde opnieuw in, of de hele solution als er een project bij zit.

C# in `.razor` en `.cshtml` gaat via de code die de Razor generator ervan maakt: `Workspace/RazorSource.cs` zoekt met de `#line` regels de plek in de ene bij de plek in de andere. Completion, parameter hints, hover, go to definition en find usages gebruiken dat.

In een `class="..."` in `.html`, `.cshtml` en `.razor` geeft de completion-lijst de classes uit de gelinkte stylesheets (`commands/cssClasses.ts`), met ernaast het element zoals het er met die class uitziet. Na een `<` krijg je de HTML tags en de elementen met classes die al in het project staan, zoals `div.card` (`commands/htmlElements.ts`); de preview neemt de inhoud over van waar zo'n element het eerst gebruikt is. `cssPreview.ts` rendert dat naar een SVG image, omdat Monaco in het detailvak geen eigen HTML en styling toelaat.

## Draaien

```
cd app
npm install
npm run dev
```

`npm run dev` bouwt eerst de server. Open via "Open project..." in het menu een `.slnx`, `.sln` of `.csproj`, bijvoorbeeld uit `sample/`.

## Installer

`npm run dist` maakt in `app/dist` een setup-exe, met de server erin (`electron-builder.yml`). Wie hem installeert heeft de .NET 10 SDK nodig.

Een release maak je met een tag, die is ook het versienummer:

```
git tag v0.1.0
git push origin v0.1.0
```

`.github/workflows/release.yml` bouwt dan de installer en zet hem bij de releases op GitHub. Een geïnstalleerde app kijkt daar bij het starten of er een nieuwere is, en installeert die bij het afsluiten.

## Tests

```
dotnet test server.Tests
```

De tests draaien op een solution in memory (geen MSBuild, geen Claude) en dekken wat Roslyn doet: Extract method, Safe delete, completion, signature help, hover, kleuren, `///`, implementaties bij go to definition, Create dependency (wat het herkent en waar de registratie komt), types valideren, de diff in previews en formatteren in de stijl van de file.

## Run profiles

Naast losse projecten kun je run profiles maken via "New profile..." onderin de run-dropdown; het potloodje naast een profile bewerkt het. Een profile staat in `.ide/run-profiles.json` naast de solution en is bedoeld om te committen. Je kiest de projecten, "Analyze project" leest de solution door met alleen read tools en geeft de keuzes die hij vond (environment, launch profiles, docker services, migrations, env file, ...) met een voorstel ingevuld. Daarna schrijft "Configure steps" de stappen op basis van je keuzes en ga je naar de tweede pagina van de dialog, met de steps en de try run. Komt een try run niet op of vraagt Claude iets, dan gaat de dialog vanzelf terug naar de options, met kort waarom. Command-stappen moeten slagen voordat de volgende start, project-stappen blijven draaien. Secrets horen in de env file, niet in het profile.

Elk project in een profile heeft een `ready`: een regex voor de regel die het print als het draait ("Now listening on" voor een API). Kan Claude die niet uit de code halen, dan vraagt hij het bij de options. "Try run" draait het profile zoals het in de dialog staat één keer, tot alle projecten ready zijn, een stap faalt of een project stopt, of na drie minuten, en stopt dan alles. Claude kijkt naar de output: komt het niet op, dan staan de issues bovenaan de options en zijn zijn vragen gemarkeerde options; daarna weer Configure steps, dat meeneemt wat de run liet zien. Een nieuw profile kan pas opgeslagen worden als de steps zoals ze er staan een keer zijn opgekomen; tot die tijd staat Try run op de plek van Save. Bij een bestaand profile staan ze naast elkaar.

## Shortcuts

- Alt+Enter: acties voor het symbol onder de cursor, met een selectie Extract method, en op een naam die nog niet bestaat (`_exporterFactory.Create(...)`) Create dependency
  - Op een type: Move to file, en als nog niets het gebruikt Propose integration. Claude zoekt dan in de hele solution waar het thuishoort en past die code aan, ook als dat structureel is (static weg, injectie, registratie). Roslyn compileert het resultaat; nieuwe errors gaan één keer terug naar Claude, en je krijgt de preview.
  - Op `@code` in een `.razor`: Move to `.razor.cs`, als partial class met de usings die het nodig heeft.
- Alt+Insert: Generate, iets toevoegen aan de class waar de cursor in staat
- Ctrl+T: zoeken naar files, types en members; Tab vult de naam aan, `naam:12` gaat naar regel 12
- F12 / Ctrl+klik: naar de definitie, ook vanuit `@Naam` en component-tags in Razor, van een CSS class naar zijn regels en andersom; buiten de solution de echte source via SourceLink (read-only)
- Shift+F12: usages zoeken, ook in de C# van `.razor` en `.cshtml`, en van een CSS class
- Ctrl+Shift+F: zoeken in alle files (Aa, hele woorden, regex)
- Ctrl+R M: extract method op de selectie
- Ctrl+R R: rename, overal in de solution en de file mee als het type zo heet
- Ctrl+R D: safe delete, met in de preview wat het nog gebruikt
- Tab na een afkorting: live template (`prop`, `propg`, `field`, `ctor`, `method`, `if`, `else`, `foreach`, `for`, `while`, `try`, `using`, `cw`); staan ook in de completion-lijst
- Ctrl+- / Ctrl+Shift+-: terug en weer vooruit naar waar je was (ook de muisknoppen)
- Ctrl+Shift+B: solution builden
- Shift+F10: geselecteerde run configuratie starten
- Ctrl+F2: stoppen
- Alt+P: naar de preview van Razor en CSS, en weer terug
- Alt+0: de Git-tab, met wat er gewijzigd is en de commit
- Alt+H: de git-geschiedenis van de file waar je in zit
- Alt+B: git blame voor de regelnummers, en weer weg
- Alt+4: Run panel
- Alt+6: Problems panel
- Ctrl+F4: tab sluiten
- Ctrl+S: opslaan
- Ctrl+Shift+S: alles opslaan
