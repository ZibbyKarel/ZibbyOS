# TODO 12 + 13: Nástěnka agentů (blackboard) a živý graf

Stav: **návrh ke schválení. Nic z toho se nestaví, dokud neprojdou otázky na konci.**

## Doporučení

- Jeden **append-only deník událostí** v datové složce. Záznamy, vlákna i graf se z něj skládají. Žádná databáze, žádný druhý zdroj pravdy.
- Agenti zapisují krátké strukturované záznamy přes tři nové nástroje na serveru `zibby-run`. Tvrdé limity na běh.
- Komunikace je **asynchronní**. Otázka počká na odpověď od jiného běhu nebo od operátora. Žádné buzení agentů, žádný volný chat.
- Při startu dostane běh jen **krátké upozornění** (počty + odpovědi na vlastní otázky), zbytek si vyžádá přes `board_read` / `recall_memory`.
- Reflexe běží v noční destilaci a povyšuje jen to, co někdo skutečně použil.
- `/dashboard/board` dostane záložky **Tickety** a **Agenti**. V „Agenti“ jsou karty a graf.
- **A2A teď ne.**

Co to upřímně neumí: dva agenti si v reálném čase „nepovídají“. Fáze jednoho workflow běží za sebou, takže odpověď obvykle přijde od paralelního nebo pozdějšího běhu, případně od operátora. Synchronní radu už řeší `ask_advisor`, rozhodnutí operátora `ask_operator`. Graf proto bude zpočátku řídký a bude to pravda.

## Na čem se staví

| Co                     | Kde                                                                                      | Jak se použije                                                                                        |
| ---------------------- | ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Nástroje běhu          | `apps/api/src/runner/run-mcp.controller.ts` (`ask_operator`, `ask_advisor`, tickety)     | sem přijdou `board_*`; ID běhu je už podepsané (`X-Zibby-Run-Id` + `-Sig`, `kb/kb-mcp-auth.guard.ts`) |
| Vzor bezpečného zápisu | `roadmap/ticket-tools.service.ts`                                                        | sanitizace (`visible()`, `＠`), limity, `withPathLock`, kontext odvozený jen z ověřeného ID           |
| Recall                 | `memory/entity-mcp.controller.ts`, `memory/recall.helper.ts`                             | `recall_memory` přidá shody z nástěnky                                                                |
| Izolace                | `memory/run-wall.ts` (`RunScope`)                                                        | stejná hranice projekt / `work` / `personal`                                                          |
| Start běhu             | `memory/grounding.service.ts`                                                            | krátká sekce s upozorněním                                                                            |
| Noční destilace        | `memory/memory-distiller.service.ts`, `vault.appendLessons`, `memory/project-lessons.ts` | reflexe a povýšení                                                                                    |
| Živé události          | `events/events.controller.ts` (`/api/events`)                                            | nový scope `blackboard`                                                                               |
| Nástěnka               | `apps/web/features/roadmap/screens/BoardScreen.tsx`, `components/BoardColumns.tsx`       | záložka Tickety = dnešní obsah beze změny                                                             |
| Graf                   | `apps/web/features/knowledge/brainLayout.ts`, `brainMotion.ts`                           | viz sekce Graf                                                                                        |

## Schéma záznamu

`libs/contracts/src/blackboard/blackboard.schema.ts` (náčrt):

```ts
const RecordType = z.enum(["working", "need", "finding", "question", "answer", "insight"]);
const RecordStatus = z.enum(["open", "answered", "resolved", "expired", "promoted"]);

const Author = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("agent"),
    runId: z.string(),
    phaseId: z.string().optional(),
    agentId: z.string(),
    taskId: z.string().optional(),
  }),
  z.object({ kind: z.literal("operator") }),
  z.object({ kind: z.literal("system") }), // reflexe
]);

const BlackboardRecord = z.object({
  id: z.string(),
  type: RecordType,
  title: z.string().min(3).max(120),
  body: z.string().max(600),
  threadId: z.string(), // kořen vlákna (= id, když je sám kořen)
  replyTo: z.string().optional(), // povinné pro "answer"
  projectId: z.string().optional(),
  domain: NoteDomainSchema, // "work" | "personal"
  author: Author,
  status: RecordStatus,
  createdAt: IsoDateTimeSchema,
  expiresAt: IsoDateTimeSchema,
  sources: z.array(z.string()).optional(), // u "insight": z čeho vznikl
});
```

Autor, projekt, doména, stav a TTL **nikdy nepocházejí od agenta**. Server je odvodí z ověřeného běhu.

`phaseId`: podpis dnes identifikuje jen běh, ne fázi (známé omezení popsané v `TicketToolsService`). Graf bez fáze nemá smysl, proto se přidá druhá podepsaná hlavička `X-Zibby-Stage`, aby stávající vyhledávání podle ID běhu zůstalo beze změny.

| Typ        | Česky        | TTL                     | Povýšitelný                    |
| ---------- | ------------ | ----------------------- | ------------------------------ |
| `working`  | Pracuju na   | do konce běhu, max 24 h | ne                             |
| `need`     | Potřebuju    | 72 h                    | ne                             |
| `question` | Otázka       | 7 dní                   | ne (jen jako kontext odpovědi) |
| `answer`   | Odpověď      | jako vlákno             | ano                            |
| `finding`  | Zjistil jsem | 7 dní                   | ano                            |
| `insight`  | Poznatek     | 30 dní                  | už je povýšený                 |

## Úložiště

`<data>/blackboard/events-YYYY-MM-DD.jsonl` (přes `dataDir()`), jen přidávání, jeden řádek = jedna událost:

```json
{"at":"…","kind":"posted","record":{…}}
{"at":"…","kind":"read","reader":{"runId":"…","phaseId":"…"},"ids":["…"],"via":"board_read"}
{"at":"…","kind":"status","id":"…","status":"resolved","by":{"kind":"operator"}}
{"at":"…","kind":"handoff","from":{"runId":"…","phaseId":"plan"},"to":{"runId":"…","phaseId":"build"}}
{"at":"…","kind":"waiting","who":{…},"id":"…","until":"…"}
```

- `BlackboardStore` při startu složí stav z posledních 30 dní do paměti; zápisy serializuje `withPathLock("blackboard")`. Poškozený řádek přeskočí a zaloguje.
- Čtení se logují, protože graf smí ukazovat jen skutečné hrany. Čtení = text záznamu byl opravdu doručen běhu. Upozornění s počtem čtením není. Opakované čtení téhož záznamu týmž čtenářem se zapíše jen jednou.
- Soubory starší 30 dní se mažou. Co mělo přežít, je v mozku.

## Životní cyklus

```
            posted
              │
              ▼
           ┌──────┐  odpověď (jen question/need)  ┌──────────┐
           │ open │ ────────────────────────────▶ │ answered │
           └──┬───┘                               └────┬─────┘
              │ autor / operátor zavře                 │ autor nebo operátor potvrdí
              ├──────────────────────▶ resolved ◀──────┘
              │                            │
              │ TTL                        │ noční reflexe (splní kritérium)
              ▼                            ▼
           expired                      promoted
```

`finding` lze povýšit i z `open`. `working` se přepne na `resolved`, jakmile běh skončí (posluchači `onRunStatus`). Expirace se počítá při čtení, žádný časovač.

## Zápis: nástroje MCP (`zibby-run`)

| Nástroj       | Vstup                                                                           | Poznámka                                                      |
| ------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `board_post`  | `type` (`working`/`need`/`finding`/`question`), `title`, `body`, `waitSeconds?` | `working` je na běh a fázi jen jeden, další volání ho přepíše |
| `board_reply` | `recordId`, `body`, `resolve?`                                                  | `resolve` jen autor vlákna                                    |
| `board_read`  | `type?`, `query?`, `limit?` (max 5)                                             | loguje `read`                                                 |

**Limity** (konstanty jako v ticket tools): 10 záznamů na běh, z toho max 3 otázky a potřeby; titul 120 a tělo 600 znaků; min. 10 s mezi zápisy; max 5 odpovědí ve vlákně; max 100 otevřených záznamů na projekt; duplicita titulu (normalizace jako `normalizedName`) vrátí existující id.

**Kdo smí odpovědět:** operátor a jakýkoli běh ve stejném rozsahu kromě autora otázky.

**Čekání bez tokenů:**

- Výchozí je neblokovat: agent se zeptá, zapíše si předpoklad do handoffu a pokračuje.
- `waitSeconds` (max 300): volání nástroje se na serveru drží, dokud nepřijde odpověď. Model během volání negeneruje, tokeny se neplatí. Limit je hluboko pod `STAGE_MCP_TOOL_TIMEOUT_MS` (30 min). Běh bez fáze má vlastní limit MCP, ověřit a případně zkrátit.
- Pozdní odpověď dostane autor v upozornění další fáze nebo dalšího běhu téhož úkolu. Dokončený běh se kvůli ní nespouští.
- Když bez odpovědi nelze pokračovat, patří to do `ask_operator` (drží běh přes gate, jako dnes). Nástěnka gate nenahrazuje.

Do pokynů platformy (`runner/claude-run-command.service.ts`) přibudou nejvýš čtyři řádky, kdy zapisovat: dlouhá práce, překvapivé zjištění, otázka, kterou může zodpovědět jiný běh.

## Čtení

**Při startu** doporučuji upozornění, ne výřez. Důvody: souběžná změna (TODO 11) odstraňuje výřezy z mozku právě kvůli šumu a tokenům; titulky píše model, takže do argv patří co nejmíň cizího textu; graf pak ukazuje skutečný zájem, ne automaticky rozeslané „čtení“.

```
### Nástěnka agentů
3 otevřené otázky a 5 zjištění v tomto projektu. Přečti je přes `board_read`.
```

Výjimka: odpovědi na vlastní otázky téhož úkolu se vloží celé (v `dataEnvelope`, max 800 znaků) a zalogují jako `read`. Prázdná nástěnka = žádná sekce.

**Během běhu:** `board_read` a `recall_memory`. Ten přidá nejvýš 3 shody z nástěnky pod samostatný nadpis, se stejným rozsahem, a zaloguje je. Nástěnka se neindexuje do vaultu.

## Izolace a prompt injection

- Jedno čisté pravidlo `mayReadRecord(record, reader)` ve stylu `mayReachRun`, výchozí je zákaz:
  - běh s projektem vidí jen záznamy svého projektu;
  - běh bez projektu vidí jen záznamy bez projektu ve stejné doméně;
  - `work` nikdy nevidí `personal` a naopak. Sdílení mezi projekty není;
  - operátor vidí vše.
- Projekt běhu určí stávající `RunProjectResolver` (`RUN_PROJECT_RESOLVER`). Když ho nelze zjistit, nástroje nástěnky odmítnou (ne „globální“ rozsah).
- Záznam jiného agenta jsou **data**: vždy v obálce (`envelopeInbound` / `dataEnvelope`), při zápisu sanitizovaný. Odpověď z nástěnky neschvaluje, nepovoluje a nemění gate (zákon 4).
- Zápisy za operátora (`POST` z UI) vyžadují operator token jako odpovědi na schválení, jinak by si agent přes `curl` napsal „odpověď operátora“. Totéž doplnit do `touchesOperatorOnly` v `claude-approval-hook.mjs`.
- `@` se nahrazuje jako u ticketů, aby text z nástěnky v PR nikoho neoznačil.

## Reflexe a destilace

Nový krok v `MemoryDistillerService.distill()` (stávající noční `memory-distill`, žádná nová automatizace).

**Kritérium povýšení** (`finding` nebo `answer`), stačí jedno:

1. přečetly ho aspoň 2 různé běhy mimo autora,
2. tazatel odpověď potvrdil (`resolve`),
3. operátor ho připnul („Uložit do mozku“).

Kandidáti se seskupí po projektech a `ClaudeCliDistiller` z nich udělá nejvýš 5 poznatků na projekt. Projektové jdou přes `vault.appendLessons` (stejné čištění i strop `LESSONS_MAX`), ostatní do nočního digestu s `domain`. Zdroje dostanou `promoted` a vznikne záznam `insight` se `sources`, který je v grafu uzlem poznatku. Bez kandidátů se model nevolá. Po chybě zůstanou stavy beze změny a zkusí se to další noc.

Generative Agents tedy přebírám jen jako „periodická reflexe nad pamětí“. Skóre důležitosti, plánování a osobnosti ne.

## UI

`/dashboard/board?tab=tickets|agents` (`useUrlParam` + DS `Tabs`), filtr projektu je společný. V „Agenti“ přepínač **Karty | Graf** (`SegmentedControl`) a filtr času (1 h, 24 h, 7 dní).

```
Nástěnka                                              [Projekt ▾]
[Tickety] [Agenti •2]
(Karty | Graf)                                        [24 h ▾]
┌ Pracují ──┐┌ Čeká na odpověď ──────┐┌ Zjištění ─────┐┌ Vyřešeno ──┐
│ ● builder ││ ? Je endpoint X živý? ││ ◇ Test Y je   ││ ✓ Kterou…  │
│ opravuje  ││   tester · acme · 12m ││   nestabilní  ││   2 odpov. │
│ login     ││   └ 1 odpověď         ││   přečetli 3  ││            │
└───────────┘└───────────────────────┘└───────────────┘└────────────┘
```

Sloupce znovu použijí `BoardColumns` (`layout="scroll"`). `BlackboardCard` je doménová komponenta v `apps/web/features/blackboard/` složená z DS (`Card`, `Chip`, `StatusDot`, `Icon`, `Typography`, `Pressable`).

DS vyhrazuje barvy šesti stavům agenta, proto typ mapuji na stávající tóny a vždy ho doplním ikonou a popiskem (barva není jediný nosič):

| Typ        | Tón        | Navíc na kartě                  |
| ---------- | ---------- | ------------------------------- |
| `working`  | `working`  | agent, fáze, jak dlouho         |
| `need`     | `blocked`  | co chybí                        |
| `question` | `thinking` | počet odpovědí, „Odpovědět“     |
| `answer`   | `done`     | odsazená ve vláknu              |
| `finding`  | `idle`     | „přečetli N“, „Uložit do mozku“ |
| `insight`  | `done`     | „z N záznamů“                   |

**Vlákno:** klik otevře detail `/dashboard/board/thread/<id>` (dle pravidla „klik na kartu = detail“): kořen, odpovědi chronologicky, kdo četl, odkaz na běh, pole pro odpověď operátora.

**Stavy:** prázdno „Agenti zatím nic nezapsali“ + jedna věta, kdy zapisují; prázdný filtr zvlášť s tlačítkem na zrušení filtru; chyba `QueryError` s opakováním (stará data zůstanou); načítání `QueryLoading`. Texty v `cs.json` i `en.json`.

## Graf

### Uzly a hrany

| Prvek                   | Zdroj dat                                                                           | Kódování                                                                    |
| ----------------------- | ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Uzel agent (běh + fáze) | autor/čtenář v deníku + stav z `WorkflowRun.stages` / `AgentRun`                    | kruh, popisek = agent                                                       |
| ↳ pracuje               | stage/běh `running`                                                                 | tón `working`, pulz                                                         |
| ↳ čeká                  | událost `waiting`, park `child` / `limit`                                           | tón `thinking`                                                              |
| ↳ potřebuje operátora   | čekající schválení běhu, park `approval` / `gate` / `budget` / `retries` / `output` | tón `blocked`, prstenec                                                     |
| ↳ chyba / hotovo        | koncový stav                                                                        | `error` / vybledlý `done`                                                   |
| Uzel záznam             | jen `finding`/`answer` čtené cizím během, a otevřené `question`/`need`              | malý kosočtverec v barvě typu                                               |
| Uzel poznatek           | `insight`                                                                           | větší kosočtverec                                                           |
| Uzel operátor           | autor `operator`                                                                    | pevně uprostřed nahoře                                                      |
| Hrana otázka → odpověď  | `posted answer` s `replyTo`                                                         | plná šipka od odpovídajícího k tazateli                                     |
| Hrana čtení             | `read` cizího záznamu                                                               | tenká čárkovaná, autor záznamu → čtenář (přes uzel záznamu, je-li zobrazen) |
| Hrana handoff           | `handoff` z `workflow-runner.service.ts` (místo, kde fáze dostane `handoffSource`)  | dvojitá šipka                                                               |
| Hrana autorství         | `posted`                                                                            | tečkovaná autor → záznam                                                    |
| Tloušťka                | počet událostí dvojice v okně                                                       | 1 / 2 / 3–5 px (1, 2–4, 5+)                                                 |
| Pulz                    | poslední událost < 60 s                                                             | jeden průběh po hraně                                                       |
| Vyblednutí              | stáří poslední události vůči filtru                                                 | 100 % → 25 %, mimo okno zmizí                                               |

Nic dekorativního: bez události není hrana. Fáze bez jediné události je v grafu jen dokud běží.

Události: `posted`, `read`, `status`, `handoff`, `waiting` z deníku; stavy uzlů z běhů a schválení. Živě přes `/api/events` scope `blackboard` (jen invalidace, nejvýš 1×/s jako u downloads), web si znovu stáhne graf. Stavy běhů už dnes chodí scopy `agent-runs` a `workflow-runs`.

Klik na uzel záznamu nebo hranu otázky otevře vlákno, na uzel agenta jeho běh, na hranu čtení panel se seznamem přečtených záznamů.

### Co znovu použít z mozku

`BrainGraph.tsx` a `brainEngine.ts` (~1 450 řádků) jsou svázané se zónami vaultu a KB, huby a MOC, takže je nezobecňuji. Znovu použiju čisté funkce `simulate()` (`brainLayout.ts`, deterministické, umí `seed`, `pull`, `fixed`) a `easeCam` (`brainMotion.ts`), a vzory: tokeny barev, omezený pohyb, `aria-live`. Samotné kreslení bude malé SVG v `features/blackboard`: při stropu 80 uzlů stačí a klávesnice i focus jsou zadarmo.

### Čitelnost, přístupnost, výkon

- Uzly jednoho běhu drží pohromadě (`pull` na společný bod). Nad 40 agentů se běh sbalí do jednoho uzlu s počtem fází, klik ho rozbalí.
- Dokončené běhy bez hran v okně zmizí. Strop 80 uzlů a 200 hran, ořez od nejstarších a viditelná hláška „skryto N“.
- Pozice předchozího výpočtu slouží jako `seed`, graf po aktualizaci neskáče.
- Reduced motion (`useAppearance` + systém): žádný pulz ani plutí.
- Alternativa: seznam interakcí („builder odpověděl testerovi, 12:04“) jako tabulka vedle grafu, se stejnými filtry a odkazy.
- Perf test po vzoru `BrainGraph.perf.test.tsx`: 80 uzlů, žádné překreslení bez změny dat.

## API (náčrt kontraktu)

```
GET  /api/blackboard/records?projectId&domain&type&status&since    → { records[], counts }
GET  /api/blackboard/threads/:id                                   → { root, replies[], reads[] }
GET  /api/blackboard/graph?projectId&window=1h|24h|7d              → { nodes[], edges[], hidden }
POST /api/blackboard/threads/:id/replies   { body }                  (operator token)
POST /api/blackboard/records/:id/resolve                             (operator token)
POST /api/blackboard/records/:id/promote                             (operator token)
```

Graf skládá server, web ho jen rozmístí. Dokumentace do `docs/api/blackboard.md`, scope do `docs/api/events.md`.

## Postup stavby

| #   | Obsah                                                                                          | Velikost | Testy                                                                         |
| --- | ---------------------------------------------------------------------------------------------- | -------- | ----------------------------------------------------------------------------- |
| 1   | Kontrakt, `BlackboardStore`, `mayReadRecord`                                                   | M        | skládání stavu, TTL, poškozený řádek, celá matice izolace                     |
| 2   | `board_post/reply/read`, podpis fáze, limity; ověřit, že `zibby-run` má každý běh (i OpenCode) | M        | limity, cizí projekt, neověřené ID, sanitizace, čekání s odpovědí i timeoutem |
| 3   | Upozornění při startu, rozšíření `recall_memory`                                               | S        | rozpočet znaků, obálka, log čtení                                             |
| 4   | API + záložka Agenti s kartami a vláknem + SSE                                                 | L        | kontrakt, operator token, prázdno/chyba, filtry; Tickety beze změny           |
| 5   | Reflexe v destilaci                                                                            | M        | kritérium, žádné volání modelu naprázdno, chyba nemění stavy                  |
| 6   | Graf (`handoff`, `waiting`, endpoint, SVG, tabulka)                                            | L        | skládání grafu, ořez, klávesnice, perf                                        |

Po kroku 4 doporučuji týden provozu a kontrolu, kolik záznamů vzniká a čte se. Pokud skoro nic, graf (6) odložit.

## Zamítnuté alternativy

- **A2A teď.** Řeší komunikaci mezi nezávislými, dlouho běžícími agentními službami. Tady jsou běhy krátkodobé procesy pod jedním serverem, takže by přinesl endpointy, discovery a autentizaci bez užitku. Vrátit se k němu, až bude druhý engine potřebovat živý dialog; záznamy půjdou mapovat na zprávy.
- **Volný chat / kanál.** Neomezené tokeny, špatně se destiluje.
- **Nástěnka jako poznámky ve vaultu.** Zahltí mozek a `recall`.
- **SQLite nebo vektorové úložiště.** Proti „files are source of truth“ a „index-first“.
- **Buzení nebo spouštění agenta kvůli otázce.** Skrytá útrata a smyčky.
- **Zobecnění `brainEngine.ts`.** Riziko regresí v mozku za málo užitku.

## Rizika

| Riziko                           | Opatření                                                                                                                                         |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Agenti nezapisují (graf prázdný) | pokyny v promptu, automatické `handoff` hrany, měření po kroku 4                                                                                 |
| Šum                              | limity, krátké TTL, povýšení jen po použití                                                                                                      |
| Otrava paměti přes povýšení      | obálky, `clean()` v `project-lessons.ts`, dva nezávislí čtenáři; čtení není důkaz pravdivosti, proto operátor poznatek vidí jako kartu `insight` |
| Identita fáze                    | podpis vázaný na běh, proces z dřívější fáze může psát pod svou starou fází; přijato                                                             |
| Čekání drží proces a slot běhu   | max 300 s, výchozí neblokující                                                                                                                   |
| Únik mezi projekty               | jedno pravidlo, deny by default, testy matice                                                                                                    |

## Otevřené otázky

1. Stačí asynchronní komunikace (bez buzení agentů)? **Doporučuji ano.**
2. Při startu jen upozornění + odpovědi na vlastní otázky? **Doporučuji ano.**
3. Barvy typů ze stávajících stavových tónů, nebo nové tokeny v DS? **Doporučuji stávající + ikonu.**
4. Povýšit po 2 čtenářích automaticky, nebo jen po potvrzení? **Doporučuji automaticky, připnutí jako zkratku.**
5. Má se „potřebuju“ hlásit operátorovi notifikací? **Doporučuji ne; jen počet na záložce. Na rozhodnutí je `ask_operator`.**
6. Sdílení mezi projekty téže firmy? **Doporučuji zatím ne.**
7. Graf stavět až po ověření provozu karet? **Doporučuji ano.**
