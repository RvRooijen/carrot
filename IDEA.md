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

## Open vragen

- Welke acties zou ik zelf het vaakst gebruiken?
- Eigen IDE of een plugin op een bestaande editor?
