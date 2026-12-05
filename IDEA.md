# IDE idee

## Probleem

Met AI-tooling ben ik steeds minder zelf met de code bezig. Agents en chat-interfaces genereren grote blokken code op eigen initiatief, en wat overblijft is een diff goedkeuren. Het werkt vaak voor 90%, maar daardoor kijk ik minder kritisch, haal ik niet meer de kwaliteit die ik wil en snap ik niet altijd wat ik bouw.

Wat ik geprobeerd heb naast claude code of een pure coding harnas:

- Rider met een chat ernaast: voelt als een losse collega naast de editor, niet als onderdeel van het werk.
- T3 Code: alleen chat en een diff-scherm, te ver van de code af.

Wat wel goed voelde was de vroege Copilot autocomplete: klein, in de flow, ik bleef zelf aan het stuur.

## Idee

Een IDE waarin ik zelf programmeer en in de files bezig ben, en AI een slimmer gereedschap is in plaats van iemand die het werk overneemt.

Denk aan de refactor-acties van Rider (extract method, extract class, Alt+Enter context actions), maar dan met een LLM erachter:

- Ik bepaal wanneer een actie draait en op welk stuk code.
- Kleine, afgebakende scope, geen grote blokken code op eigen initiatief.
- Het resultaat is klein genoeg om meteen te snappen en te beoordelen.

### Geen vrije tekst

Communicatie met de AI gaat via contracten en symbols, niet via prompts in vrije tekst. De code zelf is de input: interfaces, signatures, types en de symbols waar ik op sta. Daardoor kan de AI nooit verder gaan dan wat ik in het contract heb vastgelegd.

### Interactie

Werkt zoals Alt+Insert (Generate) en Ctrl+R R in Rider: ik sta op een symbol, druk een shortcut en krijg een popup met wat we gaan doen.

- Vaste set acties, geen door de AI verzonnen opties.
- Welke acties je ziet hangt af van het symbol, net als IntelliSense.
- Alleen de uitvoering van een gekozen actie is AI.

## Debuggen: de run als canvas

Waar AI het meest kan helpen zonder het werk over te nemen: laten zien wat mijn programma echt doet. De AI verandert hier geen code, ik blijf zelf debuggen en fixen. Het helpt me snappen wat ik gebouwd heb.

### Eén canvas

De solution als kaart op één groot canvas, dat live meebeweegt met de run (Shift+F10 / run profile).

- Bovenaan de solution: welke projecten draaien, het verkeer ertussen en naar buiten (HTTP, database), waar fouten vallen.
- Inzoomen op een project: welke classes bezig zijn, lijnen die oplichten als er een aanroep doorheen gaat.
- Inzoomen op een class: de view van die class, gerenderd in het blok zelf.

De bovenste lagen bouwt de IDE generiek; de indeling komt uit Roslyn (projecten, afhankelijkheden). Alleen de views van classes zijn maatwerk.

### Views van een class

Context click op een class, "Create view": Claude leest de class en wat hij raakt en maakt één keer een view (een HTML-pagina) die laat zien wat juist deze class doet, in een vorm die bij die class past, niet een generieke logtabel. De view hoort bij de solution (naast de run profiles) en reageert op elke run; tijdens het debuggen kost het zware model dus geen tijd.

Geïnspireerd door de views die de agent in tandem per project maakt (zoals de Story-view in adult-vn).

### Events: door de IDE vastgelegd

De IDE definieert de events, views luisteren alleen. Claude gebruikt de API bij het maken van een view, maar bedenkt hem niet; zo zijn views voorspelbaar en is er per view niets nieuws te bouwen.

- Run: start en stop, met profile en exit code.
- Output: regels van stdout en stderr.
- Logs: gestructureerd (`ILogger`), met template en waarden.
- Exceptions: ook first-chance, zodat ingeslikte exceptions zichtbaar zijn.
- HTTP: uitgaande requests en responses, bodies meegelezen zonder de stream te verbruiken, secrets gemaskeerd.
- Methods: breakpoints die niet stoppen. Enter en exit van een method met argumenten, resultaat of exception; bij async pas als de Task klaar is. De view bepaalt waar ze staan, de IDE zet ze bij elke run opnieuw.
- Samenhang: elk event (ook logs, HTTP en exceptions) heeft een parent-id: de call-id van de dichtstbijzijnde gevolgde aanroep in dezelfde async flow, zodat parallelle aanroepen uit elkaar te houden zijn.
- Filter `within`: een type (`Namespace.Type`) of member (`Namespace.Type.Member`); een event telt mee als het gebeurt terwijl zo'n aanroep in dezelfde async flow loopt, ook als die zelf niet gevolgd wordt.
- Hoeveelheid: per trace kies je wat er van argumenten en resultaat meekomt (alles, een paar namen, alleen tellen, niets), met grenzen voor strings en lijsten. Wat afgekapt is, zegt hoe lang het was. Een trace die heel vaak afgaat (per streamregel) krijgt een limiet per seconde, en het volgende event zegt hoeveel er zijn overgeslagen.
- Toestand: velden van het object en static fields van de class, als snapshot bij enter en exit.
- De andere kant op: naar een member in de code springen.

Alles zonder dat ik code hoef aan te passen. De API, zoals een view hem krijgt:

```ts
type Target = { type: string; member: string };       // volledige typenaam en member
type Within = string;                                  // "Namespace.Type" of "Namespace.Type.Member"
type Base = { t: number; runId: string; parentId?: string };  // t: ms sinds de run startte

// Een afgekapte waarde in een snapshot: string, lijst of byte[].
type Truncated = { truncated: true; kind: "string" | "list" | "bytes"; length: number; head?: unknown };

type Capture = "all" | "none" | "count" | string[];   // string[]: alleen deze argumentnamen; count: alleen lengtes

declare const ide: {
  /** Eén keer na het abonneren. Traces staan klaar voor de volgende run; events van een lopende run komen opnieuw. */
  ready(): void;

  run(cb: (e: { phase: "start" | "exit"; runId: string; profile: string; t: number; exitCode?: number }) => void): void;
  output(cb: (e: Base & { stream: "stdout" | "stderr"; text: string }) => void): void;
  logs(filter: { category?: string; minLevel?: string; within?: Within }, cb: (e: Base & { level: string; category: string; template: string; values: Record<string, unknown>; message: string }) => void): void;
  /** First-chance: ook ingeslikte exceptions. */
  exceptions(filter: { within?: Within }, cb: (e: Base & { type: string; message: string; at?: Target }) => void): void;
  /** Uitgaand HTTP. Bodies meegelezen, nooit verbruikt; een body komt in delen (phase "body"); secrets gemaskeerd. */
  http(filter: { within?: Within; url?: string }, cb: (e: Base & { phase: "request" | "response" | "body" | "error"; requestId: string; method?: string; url?: string; status?: number; headers?: Record<string, string>; body?: string; message?: string }) => void): void;
  /** Een breakpoint dat niet stopt. Exit van een async method komt als de Task klaar is.
      Waarden zijn JSON-snapshots met C#-namen; JsonNode als JSON, tuples als { Item1, Item2 }, afgekapt als Truncated. */
  trace(target: Target, options: {
    args?: Capture; result?: "value" | "count" | "none";
    self?: string[]; statics?: string[];               // velden van this en static fields van het type
    maxString?: number; maxItems?: number;
    perSecond?: number;                                // daarboven overgeslagen, geteld in `dropped`
  }, cb: (e: Base & {
    phase: "enter" | "exit"; callId: string; dropped?: number;
    args?: Record<string, unknown>; self?: Record<string, unknown>; statics?: Record<string, unknown>;
    result?: unknown; error?: { type: string; message: string }; cancelled?: boolean }) => void): void;

  /** Spring in de editor naar een member; `find` kiest de eerste regel erin met die tekst. */
  reveal(target: Target & { find?: string }): void;
  /** Het blok op het canvas waar de view in staat. */
  block: { width: number; height: number; zoom: "overview" | "detail"; onResize(cb: () => void): void };
};
```

### Tests

Op `ChatEngine` in de GeneralAgent solution kwam Claude met een kaart per LLM-aanroep: pogingen en retries na een 429, afgekapte bronnen, het antwoord dat live binnenkomt, en de ruwe modeloutput naast het geparste resultaat zodat stille uitval opvalt. Logs en HTTP waren er grotendeels al; het meeste moest uit het volgen van methods komen.

Met een vaste API (de eerste versie van die hierboven) en een blok op het canvas werkte dezelfde API voor `ChatEngine` en voor `Indexer`, twee heel verschillende views. `Indexer` werd een lijst per bestand: wat er gebeurde, waarom de cache wel of niet gold, waar de tijd zat (lock, extractie, embedding) en welke fouten stil werden ingeslikt. Wat ze misten staat er nu in: parent-id en `within` vastgelegd, grip op de hoeveelheid data, limiet voor traces die vaak afgaan, static fields.

### Hoe het nu gebouwd is

- Methods volgen: na de build herschrijft de IDE een kopie (Mono.Cecil). Een gevolgde method houdt naam, signature, attributen en overrides, dus aanroepers merken niets; zijn body verhuist naar een private kopie en de method zelf meldt enter en exit. Je eigen build blijft schoon.
- In het programma: Ide.Probe als startup hook, voor de logs, exceptions en HTTP, en de parent-id via een AsyncLocal, zodat die over awaits heen klopt.
- Wat een view volgt hoeft Claude niet apart op te schrijven: de IDE legt het vast als de view `ready()` roept, en herschrijft het vanaf de volgende run. Een view die nieuw is of iets nieuws volgt zegt "run again".
- Code changes: Roslyn checkt bij elke keer laden of wat een view volgt nog bestaat; rename neemt de views mee; anders "outdated" en Update view.

## Open vragen

- Welke acties zou ik zelf het vaakst gebruiken?
- Eigen IDE of een plugin op een bestaande editor?
- Wat kost het volgen aan snelheid in een groot programma, en moet `perSecond` een standaard krijgen?
- Classes zonder view op het canvas: laten zien welke bezig zijn, zonder alles te herschrijven?
- Hoe ziet het canvas eruit als een solution groot is: wat zie je standaard, wat pas na inzoomen?
