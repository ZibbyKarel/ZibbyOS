# Cíle, autonomie, komunikace a connectory: průzkum a strategie

_2026-12-09. Průzkum kódu (stav větve `main`) a webu. Odkazy na kód jsou ve tvaru `soubor:řádek`.
Tvrzení z webu bez ověřeného primárního zdroje jsou označena (neověřeno)._

---

## Summary

**Proč cíle nefungují.** Současný Goal engine je bezpečný plánovač, který kolem jednoho modelu
staví hodně kontrol, ale ten model nemá žádné nástroje. Nejde o stratéga s orchestrací. Konkrétně:

1. **Planner je slepý a bez rukou.** `GOAL_PLANNER_AGENT` má `tools: []` a běží `readOnly`
   (`apps/api/src/goals/goal-planner.service.ts:33-52`). Nepřečte repo, nespustí test,
   nic nevyhledá a nespustí sub-agenta. Celý jeho svět tvoří prompt a JSON s fakty.
2. **Neví, co může delegovat.** V promptu chybí katalog agentů, workflow a skillů.
   `start-task.targetId` jen hádá id a když se netrefí, rozhodne o routingu klasifikátor
   (`goal-work-handlers.ts:58-110`).
3. **Nemá silnější model ani thinking.** Planner nemá `model` a běží na výchozím modelu CLI.
   Žádná eskalace (`goal-planner.service.ts:41`).
4. **`done` je jen tvrzení planneru.** Žádný verifikátor nekontroluje `predicate`
   (`goal-action-executor.ts:298-306`).
5. **Paměť je tenká.** Shrnutí úkolu má max. 500 znaků, chyba 300 (`goal-facts.ts`) a nový cyklus
   smaže kroky. Planner nevidí artefakty, diffy ani logy.
6. **Ve výchozím stavu cíl nedělá nic.** `autoDecideGoals` má default `manual`
   (`libs/contracts/src/autopilot/autopilot.schema.ts:54`), cíle i presety vznikají vypnuté
   a k rozjetí je potřeba nastavit tři neintuitivní věci (enabled, úroveň, ceiling).
7. **Slovník akcí je stavěný na údržbu PR.** `pr-action`, `message`, `merge` a `propose` míří
   na PR a Slack. Jediné opravdové sloveso pro práci je `start-task`.

**Co navrhuji (priorita č. 1): Goal Director.** Jednorázový JSON planner nahradit
**dlouhožijící session stratéga** (Opus + extended thinking, `claude -p --resume`) pro každý
cíl. Stratég:

- dostane nástroje ZibbyOS přes rozšířený `zibby-run` MCP: katalog agentů, workflow a skillů,
  spuštění workflow nebo úkolu, čtení artefaktů a zápis do deníku a paměti;
- smí přes nativní `Agent` tool spawnovat **Sonnet sub-agenty** na průzkum a paralelní práci;
- řídí se **ledgerem na disku**: `criteria.json` (kritéria úspěchu, flip jen po ověření),
  `ledger.md` (plán, fakta a hypotézy) a `journal.jsonl` (co zkusil a s jakým výsledkem);
- `done` je možné až po **nezávislém verifikátoru**;
- je ohraničený **detektorem zaseknutí**: N ticků bez pokroku spustí re-plán, po M re-plánech
  cíl zaparkuje s jednou jasnou otázkou na operátora;
- žádá operátora o **schválení obálky jen jednou**: plán, rozpočet a povolené třídy akcí.
  Akce uvnitř obálky už nevyžadují klikání.

Většina stavebních bloků v kódu už existuje: chat work-session s `--resume`, MCP server `zibby`
s ~24 nástroji a `api_call`, loop runner (maker + verifier), eskalace ve workflow, budgety a gates.
Chybí hlavně je propojit. Odhad: **fáze 0–2 (použitelné MVP) ≈ 2–3 týdny práce**.

**Upřímný názor.** ZibbyOS má výborné bezpečnostní lešení a slabou agenturu. Má ~97k řádků API,
75 modulů, 24 druhů schválení, 22 gate pravidel a 19 + 6 autonomních knobů, a přitom neexistuje
jediná entita, která by vlastnila priority. Devět nezávislých tickerů reaguje každý po svém.
Doporučuji **přestat přidávat moduly a konsolidovat**: jeden „ZIBBY Director“ (stejný mechanismus
jako Goal Director), do kterého tickery jen sypou události, jedna fronta rozhodnutí
s doporučenou volbou a risk-based auto-schvalování pro vratné akce. Dál persona komorníka
s **přiznáním, že je AI asistent** (EU AI Act čl. 50 platí od 2. 8. 2026, předstírat, že je
člověk, nedoporučuji) a connectory deklarované jako soubory nad MCP.

---

## 1. Diagnóza: jak cíle fungují dnes

### 1.1 Smyčka

```
GoalEngine tick (60 s, systemConfig.goalEngineTickMs)
  └─ pro každou instanci (projekt ve scope):
       gates: autoDecideGoals≠manual, deadline, budget, limit-window
       collect facts (tasks, prs, approvals, replies, messages)
       reconcileSteps (task done ⇒ step done)
       změnil se fingerprint / wakeAt / dirty ref?  → spusť PLANNER
  PLANNER = synthetic agent, readOnly, tools:[], 10min timeout
       prompt: cíl + predikát + rozpočet + slovník akcí (JSON schema) + ~60 řádků pravidel
               + steps + předchozí plán + facts (untrusted)
       výstup: <goal-plan>{plan, feasibility, steps[], actions[]}</goal-plan>
  EXECUTOR: ~8 kontrol (idempotence, ceiling, úroveň, pauza, budget, handler, step)
       start-task → TaskScheduler.createTask (→ klasifikátor → agent/workflow/orchestrator)
       run-loop | pr-action | message | propose | merge | note | report | wait | done | park
       cokoli odmítnutého → "report: Not done: …"
```

Soubory: `apps/api/src/goals/goal-engine.service.ts`, `goal-planner.service.ts`,
`goal-action-executor.ts`, `goal-work-handlers.ts`, `goal-facts*.ts`,
`libs/contracts/src/goals/{goal,goal-plan,goal-state}.schema.ts`, `docs/api/goals.md`.

### 1.2 Kořenové příčiny

| #   | Problém                                                                                                                                        | Důsledek                                                                                 | Kde                                                             |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| A   | Planner nemá nástroje (`tools: []`, `readOnly`, zakázané Agent/Skill/Workflow/MCP)                                                             | Strategie vzniká naslepo z jednoho odstavce                                              | `goal-planner.service.ts:33-52`                                 |
| B   | V promptu chybí katalog agentů, workflow a skillů                                                                                              | Delegace je hádání, routing dělá klasifikátor                                            | `goal-work-handlers.ts:58-110`                                  |
| C   | Planner nemá model ani thinking                                                                                                                | „Silnější model vymýšlí strategii“ dnes vůbec neplatí                                    | `goal-planner.service.ts:41`, `claude-run-command.service.ts`   |
| D   | Bezstavový single-shot, fakta oříznutá na 300/500 znaků, cyklus maže kroky, plan note se do groundingu záměrně nebere                           | Planner se neučí z pokusů a opakuje je                                                   | `goal-facts.ts`, `goal-planner.ts:75-80`                        |
| E   | Chybí verifikace `done`                                                                                                                        | Falešné dokončení (nejčastější failure mode long-horizon agentů)                         | `goal-action-executor.ts:298-306`                               |
| F   | Re-plan stojí run: N úkolů ≈ 2N+1 runů za cyklus                                                                                               | Malý budget znamená rychlé tiché zaparkování                                             | `docs/api/goals.md` (Budget)                                    |
| G   | Odmítnutá akce se neuloží jako applied a planner ji navrhne znovu                                                                              | Smyčka placených re-plánů s „Not done“                                                   | `goal-action-executor.ts:322-380`                               |
| H   | Default `manual`, cíle vznikají vypnuté, ceiling                                                                                               | Nový cíl „nic nedělá“ (proto vznikl stav `held`)                                         | `autopilot.schema.ts:54`                                        |
| I   | Fakta jsou jen o PR a úkolech: žádný stav repa, CI obecně, vault, kalendář ani soubory                                                         | Cíl typu „dodej feature X“ nemá jak měřit pokrok                                         | `goal-facts-sources.ts`                                         |
| J   | Nesoulad prompt/docs/kód u run slotů (prompt tvrdí, že úkoly čekají na slot, kód dává goal úkolům `immediate`)                                 | Paralelismus omezuje jen budget                                                          | `goal-planner.service.ts` vs `libs/contracts/.../task.schema.ts` |
| K   | Testy používají fake planner a chybí end-to-end test s reálným plannerem                                                                       | Logika je otestovaná, chování ne                                                         | `goal-engine.service.test.ts`                                   |
| L   | UI cíl jen zobrazuje, nedá se s ním mluvit ani strategii řídit                                                                                 | Operátor nemůže dodat kontext uprostřed cyklu                                            | `apps/web/features/goals`                                       |

Zbytek je naopak dobrý a stojí za zachování: soubory na disku, timeline, idempotence akcí,
budget a deadline, park stavy, merge-grant přes token, fencing nedůvěryhodných dat a rozlišení
standing a one-off cílů.

---

## 2. Cílová architektura: Goal Director

### 2.1 Principy (převzato a ověřeno jinde)

- **Orchestrator-worker se silným leadem.** Anthropic: Opus lead + Sonnet sub-agenti porazili
  samotný Opus o 90 % na research evalu. Lead si ukládá plán do externí paměti a subagentům píše
  úplný brief (cíl, formát výstupu, nástroje, hranice). Pozor: multi-agent se nehodí pro těsně
  provázaný kód, tam má zůstat single-lane Kodér loop.
  [anthropic.com/engineering/multi-agent-research-system](https://www.anthropic.com/engineering/multi-agent-research-system)
- **Krátké resumovatelné session nad souborovým stavem.** Anthropic long-running harness:
  initializer vytvoří JSON seznam kritérií (`passes:false`), každá další session vezme jednu
  položku, ověří ji end-to-end, commitne a zapíše progress. Položky smí jen flipnout, ne mazat.
  JSON, protože ho model přepisuje méně než markdown.
  [anthropic.com/engineering/effective-harnesses-for-long-running-agents](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents)
- **Task ledger + progress ledger + stall counter** (Magentic-One). Vnější smyčka drží plán,
  ověřená fakta, fakta k dohledání a hypotézy. Vnitřní smyčka se ptá: „hotovo? točíme se?
  kdo dál?“ Po N ticích bez pokroku následuje re-plán a po M re-plánech konec.
  [arxiv.org/abs/2411.04468](https://arxiv.org/abs/2411.04468v1),
  [MS Agent Framework – Magentic](https://learn.microsoft.com/en-us/agent-framework/workflows/orchestrations/magentic)
- **Nezávislý verifikátor hodnotí koncový stav, ne cestu** (LLM-as-judge s rubrikou, testy,
  browser check). Worker se nikdy nehodnotí sám.

### 2.2 Komponenty

```
                 ┌───────────────────────── Goal Director session (per goal instance) ─┐
 GoalEngine tick │  model: opus (configurable), thinking: high, claude -p --resume     │
 (wake on event, │  tools: Read/Grep/Glob, Bash(read-only allowlist), WebSearch/Fetch, │
  stall, cadence)│         Agent (Sonnet sub-agenti z katalogu), zibby-run MCP:        │
       │         │    catalog_list · start_task · start_workflow · run_skill_task       │
       ▼         │    run_loop · get_run(artifacts) · wait_for_runs · journal_append    │
  ledger files ◄─┤    criteria_set_passes(verifier-only) · memory_recall/capture        │
  (zdroj pravdy) │    propose_envelope · ask_operator · finish_turn(summary,next_wake)  │
                 └───────────────┬─────────────────────────────────────────────────────┘
                                 │ všechny akce jdou přes stávající TaskScheduler / Workflow
                                 ▼ runner / gates / budget (nic se neobchází)
                  workers: agenti, workflow (delivery loop), loops (maker+verifier)
                                 │
                                 ▼
                  Verifier run (jiný agent, read-only + testy/browser) → criteria.json
```

**Soubory cíle** (rozšíření `<data>/goals/state/<id>/<instance>/`):

| Soubor            | Obsah                                                                                                                                | Kdo píše                                                                  |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------- |
| `criteria.json`   | `[{id, text, verify: {kind: test\|judge\|command\|operator, spec}, passes, evidence?}]`                                              | Director je založí (operátor schválí v obálce), `passes` flipne jen verifier |
| `ledger.md`       | Task ledger: strategie, ověřená fakta, hypotézy, otevřené otázky, rozhodnutí                                                         | Director                                                                  |
| `journal.jsonl`   | Append-only: `{ts, turn, action, runId?, result, lesson?}`. **Přežívá cykly**                                                        | Engine + Director                                                         |
| `envelope.json`   | Schválená obálka: max. runů a USD, povolené třídy akcí (`start_workflow:[delivery]`, `message:[known]`…), deadline, eskalační kontakty | Operátor (jedno schválení)                                                |
| `session.json`    | `sessionId` pro `--resume`, počet turnů, stall counter, počet re-plánů                                                               | Engine                                                                    |

**Jeden turn Directora** (spouští ho engine při události, wakeAt nebo kadenci):

1. Engine složí krátký „wake brief“: co se změnilo od minulého turnu (dokončené runy s odkazy
   na artefakty, nová schválení, zprávy, stav kritérií) a připojí ho k resumované session.
2. Director si přečte ledger a journal, podle potřeby repo a artefakty a pošle Sonnet
   sub-agenty na průzkum (paralelně, s pravidly škálování úsilí v system promptu).
3. Rozhodne a jedná přes `zibby-run` nástroje. Každý nástroj je tenký wrapper nad
   existující službou a **všechny gates, budgety a ceiling platí dál server-side**.
4. Ukončí turn přes `finish_turn({summary, nextWakeAt?, progress: bool})`. Engine z toho počítá
   stall counter.
5. Když tvrdí, že je hotovo, `request_verification` spustí verifier. Instance je `done`,
   jen když jsou všechna kritéria `passes`.

**Stall a eskalace** (bounded state machine, jak velí North Star):

- 3 turny bez `progress` nebo bez nově splněného kritéria vedou na vynucený re-plán:
  Director dostane instrukci přepsat ledger a zvážit jinou strategii.
- Při 2. re-plánu se eskaluje model a úsilí (Sonnet → Opus → Opus + max thinking), stejný
  koncept jako `escalationFor` ve workflow runneru (`workflow-runner.service.ts:3318`).
- Po 3. re-plánu se cíl zaparkuje s **jednou konkrétní otázkou** (ne „needs you“, ale „Mám
  zvolit A nebo B, protože…“) a s návrhem odpovědi.

**Session hygiena.** Kontext se po dosažení limitu kompaktuje: když session přeroste prahovou
hodnotu, engine ji uzavře a další turn začne novou session z ledgeru a journalu. Ledger je
zdroj pravdy, session je jen cache. Ochrana proti prompt injection zůstává: výstupy runů,
zprávy a webový obsah vstupují jako `untrusted-data` a Director nemůže měnit `envelope.json`,
gates ani `criteria.json.passes`.

### 2.3 Co se z dnešního enginu zachová a co zmizí

| Zachovat                                                                                                | Nahradit nebo odstranit                                                                         |
| ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Tick, dirty refs, fingerprint (rozhodují, kdy budit)                                                    | `GOAL_PLANNER_AGENT` read-only single-shot, nahradí ho Director session                         |
| Budget, deadline, park stavy, resume                                                                    | `<goal-plan>` JSON jako jediný kanál akcí, nahradí ho tool calls                                |
| Idempotence akcí (actionId, teď na úrovni tool callu)                                                   | 8 vrstev refuse→report v executoru, zůstane jen server-side gate nástroje                       |
| merge-grant, never-rules, ceiling                                                                       | Oddělené `steps[]` mazané cyklem, nahradí je kritéria + journal                                  |
| `message` pravidla (pracovní doba, 2 na osobu)                                                          | Nesoulad slotů: goal úkoly půjdou přes run-slots, explicitně                                    |
| Timeline (UI)                                                                                           |                                                                                                 |

### 2.4 Implementační plán

Contract-first podle `libs/contracts/README.md`.

**Fáze 0: rychlé výhry (2–3 dny, bez změny architektury)**

- Přidat `plannerModel` a `plannerThinking` do `Goal` (default `opus` / `high`) a předat
  `--model`/`--effort` v `startSynthetic`.
- Vložit do promptu planneru **katalog** (id, název a jednořádkový popis agentů, workflow
  a skillů) přes `CatalogService`.
- Prodloužit fakta: `summary` až 2000 znaků, přidat cestu k artefaktu runu a posledních 20
  záznamů timeline, a přestat mazat kroky při novém cyklu (archivovat je do journalu).
- `done` přes verifikaci: když má cíl `loop`, `done` spustí verifier. Jinak spustit
  read-only judge run s `predicate` a fakty.
- Onboarding: v dialogu „Vytvořit cíl“ jeden přepínač „Nech ZIBBYho jednat (Poloautomat)“,
  který nastaví `enabled`, `autoDecideGoals=semi` pro scope a ceiling tier2 (operátorský
  token, jedno potvrzení).
- Opravit nesoulad slotů (prompt + `docs/api/goals.md`).

**Fáze 1: `zibby-run` MCP pro autonomní běhy (≈ 1 týden)**

- Rozšířit `apps/api/src/runner/run-mcp.controller.ts` (dnes jen `ask_operator` a `ask_advisor`)
  o profilovou sadu nástrojů. Recyklovat implementaci z `chat/chat-mcp.controller.ts`
  a allowlist z `chat/self-api/self-api.catalog.ts`. Nové nástroje: `catalog_list`,
  `start_task`, `start_workflow`, `get_run`, `wait_for_runs`, `memory_recall`,
  `journal_append`, `finish_turn`, `request_verification`.
- Každý nástroj má **profil** (`goal-director`, `workflow-phase`, …) a server-side kontrolu
  obálky a budgetu. Rozhoduje engine, ne prompt.
- Contract: `libs/contracts/src/goals/goal-director.schema.ts` (ledger, criteria, envelope,
  journal entry, turn result).
- Tím se zároveň vyřeší obecný nedostatek: „workeři neumí zpětně volat ZibbyOS“
  (orchestrace je dnes jen jednoúrovňová, shora).

**Fáze 2: Goal Director session (≈ 1–1,5 týdne)**

- `GoalDirectorService`: správa session (`--resume`, uložené `sessionId`), wake brief, stall
  counter, eskalace modelu a parkování. Využít runner chat work-session
  (`docs/superpowers/plans/2026-12-05-chat-work-sessions.md`), ale v **gated profilu**
  (autonomní běh, ne operátorská session, takže gates platí).
- Povolit `Agent` tool + `--agents` katalog a do system promptu dát šablonu briefu pro
  sub-agenty a pravidla škálování úsilí (1 agent na fakt, 3–5 na srovnání, 10+ na široký
  průzkum).
- Verifier: nový generický agent `verifier` (read-only + test/browser nástroje). Kritérium
  s `verify.kind=test|command` se ověřuje deterministicky bez LLM.
- Feature flag `goal.engine: "planner" | "director"`, aby šlo migrovat cíl po cíli.

**Fáze 3: řízení a UX (≈ 1 týden)**

- Detail cíle: ledger, kritéria (zelená/šedá s evidencí), journal a **chat s Directorem**:
  operátor do session pošle zprávu, která se připojí jako operátorský vstup do dalšího turnu.
  Je to jediné místo, kde operátor strategii ovlivňuje.
- „Schválit obálku“ jako jediné povinné schválení při startu cíle.
- Eval sada ~20 cílů s očekávaným koncovým stavem (research → note, malá feature → PR
  se zelenými testy, cleanup repa…). Bez ní se prompty ladí naslepo.

**Fáze 4: kompozice** – cíl smí založit podcíl (spec to dnes vylučuje,
`docs/plans/goals-mandates-spec.md:234`). Artefakt jednoho cíle je vstup dalšího („research
přes noc → postav app“) a Director smí navrhnout nový workflow nebo skill (přes agent-factory
s approval).

### 2.5 Rizika

- **Cena.** Multi-agent spotřebuje ~15× víc tokenů než chat. Proto obálka s USD limitem,
  Sonnet pro workery, Opus jen pro rozhodovací turny a turn jen při události.
- **Prompt injection přes výstupy.** Director čte nedůvěryhodný obsah. Proto o oprávněních
  rozhodují server-side profily nástrojů, nikdy model. To platí už dnes a musí to zůstat.
- **Coupled coding.** Kód má Director delegovat na stávající delivery workflow
  (Architekt → Kodér ⇄ Review → Tester), ne na roj paralelních agentů.

---

## 3. Autonomie: proč pořád klikáš

### 3.1 Inventář

- **24 druhů schválení** (`libs/contracts/src/approvals/approval.schema.ts:13-130`),
  **22 gate pravidel**, z toho 17 ve výchozím stavu `ask` (`libs/contracts/src/gates/system-rules.ts`),
  **19 autonomy actions + 6 capabilities** na stromu firma/tým/projekt
  (`libs/contracts/src/autopilot/autonomy-actions.ts`).
- Režim autopilota má default `manual`, a kde chybí buňka, platí taky manual.
- `RiskSchema` (low/medium/high) se jen zobrazuje a na rozhodnutí nemá vliv
  (`common.schema.ts:43-46`).
- Chybí batching, „schválit podobné“, default při neodpovědi a expirace (kromě `chat`, 300 s).
  Ostatní čeká až 24 h a blokuje běh.
- Meta-schválení (review rule, agent proposal, comms graduation) práci neposouvají.
- `goal-decision` a `goal-message` se nikdy auto-neschvalují, takže právě autonomní řidič
  je nejvíc spoutaný.

### 3.2 Doporučení (v pořadí dopadu)

1. **Preset „Důvěřuji ZIBBYmu“.** Jedním klikem (s tokenem) nastaví rozumné `auto` pro vratné
   akce napříč stromem. Vratné akce jsou PR, push na `zibby/*` a vlastní PR větve, review jako
   COMMENT, CI rerun, odpovědi na známé kontakty v grounded třídách a start úkolů a workflow
   v rámci budgetu.
2. **Klasifikace podle vratnosti a dosahu, ne podle druhu.** Sjednotit `pr-rebase`,
   `pr-ci-rerun`, `pr-fix-ci` a `pr-address-comments` do jednoho druhu „push na vlastní větev
   po změně agentem“ s jednou politikou.
3. **Risk klasifikátor před lidským gate** podle Claude Code auto mode: dvoustupňový (rychlý
   filtr, pak CoT jen na zachycené). Vidí **jen operátorovy instrukce a strukturovanou akci**,
   nikdy výstupy nástrojů ani text agenta, takže se s ním nedá argumentovat. Never-rules
   zůstávají deterministické a běží první. Circuit breaker: 3 blokace za sebou nebo 20 za
   session vrací běh do manuálu. (Anthropic sám přiznává 17 % false negative na „overeager“
   akcích. Proto jen pro vratné třídy.)
   [anthropic.com/engineering/claude-code-auto-mode](https://www.anthropic.com/engineering/claude-code-auto-mode)
4. **Naučená pravidla „vždy povol tuto třídu“.** Jeden klik vytvoří scoped pravidlo (akce +
   cíl + omezení + expirace). Nikdy nesmí vzniknout z kontextu dosažitelného injekcí.
   Týdenní přehled pravidel v briefingu.
5. **Plán-level schválení (obálka).** Schválíš plán a hranice cíle jednou a akce uvnitř
   obálky už neklikáš. Toto je hlavní páka pro cíle.
6. **Digest.** Nespěchající schválení se sbírají do briefingu s „schválit vše“ / per-položka.
   Vyrušit smí jen urgentní věc. Denní strop vyrušení.
7. **Default při neodpovědi** pro vratné akce (např. „za 4 h provedu, pokud neřekneš ne“).
   Nikdy pro Tier-3 a never.
8. **Auto-graduace z dat.** Třídu schválenou > 95 % na N vzorcích systém sám navrhne povýšit
   a při spiku odmítnutí ji sníží. Comms graduation už to dělá pro odpovědi, stačí to
   zobecnit.
9. **Jedna fronta rozhodnutí s doporučenou volbou.** Briefing dnes jen reportuje a 24 druhů
   schválení vypadá každý jinak. Sjednotit karty na tvar „Co / proč / doporučuji / co se
   stane, když nic“.

---

## 4. Komunikace s lidmi: persona komorníka

### 4.1 Dnešní stav

- Inbound je 7 druhů (Slack, e-mail, kalendář, GitHub, GitLab, Jira, Sentry) a outbound
  jde přes Slack, GitHub, GitLab a Jiru. **Všechno pod operátorovým účtem, bez jakéhokoli
  označení.**
- **E-mail nikdy nedojde k návrhu odpovědi**: `NOTIFY_ONLY_KINDS = {"email"}`
  (`apps/api/src/channels/notify-only-kinds.ts:13`). SMTP kód existuje, ale je nedosažitelný.
  Má hardcoded subject `"Re: your message"`, chybí `References` i podpis
  (`email.adapter.ts:190-206`). `channels/README.md:84-99` tvrdí opak, takže je zastaralý.
- Pro odchozí zprávy neexistuje persona: `chat/chat-persona.ts` mluví jen s operátorem
  a `ProjectPersonSchema.comms_style` API nikdy nečte. Prompt `ReplyDraftService` nemá vstup
  pro tón, jazyk ani podpis.
- Model kontaktů je jen `project.identity.people[] {name, role, vip}`. VIP se detekuje
  substringem jména v textu (`channel-triage-flow.service.ts:456`), což je křehké
  a spoofovatelné. Chybí propojení Slack ID, e-mailu a GitHub handle i paměť konverzace
  s člověkem.
- Silné stránky: inbound je data (Law 4), „konkrétní odpověď, nebo žádná“, ledger odpovědí
  s graduací a reply autonomy je ve výchozím stavu vypnutá.

### 4.2 K „tvářit se jako člověk“

Upřímně: **nedoporučuji, aby ZIBBY předstíral, že je člověk.** Doporučuji, aby vystupoval
jako **tvůj AI komorník pod vlastním jménem**. Důvody:

- **EU AI Act čl. 50(1)** (platí od 2. 8. 2026) požaduje, aby lidé věděli, že komunikují
  s AI, pokud to není zjevné. Jestli se to vztahuje na osobního asistenta jednoho člověka
  (výjimka pro neprofesní osobní použití), je otázka pro právníka. ZIBBY je ale stavěný pro
  **profesní** delivery engagementy s klienty, takže riziko je reálné.
  ([Goodwin](https://www.goodwinlaw.com/en/insights/publications/2026/08/alerts-technology-dpc-eu-ai-act-transparency-obligations-now-in-force),
  [Ropes & Gray](https://www.ropesgray.com/en/insights/viewpoints/2026/08/102nfqm/you-talkin-to-me-operationalising-the-eu-ai-acts-transparency-obligations))
- **Důvěra klientů.** Když se ukáže, že „ty“ jsi byl bot, škoda je větší než přínos.
- **Praktický přínos.** Komorník s identitou („Zibby, asistent X“) může psát věci, které by
  operátor sám nenapsal („ověřím u něj a dám vědět“), a jasně odliší vlastní závazky
  operátora od rutinní koordinace.

Funguje to i bez skrývání: komorník může být přirozený, zdvořilý a lidsky znějící. Lidský
tón ano, lež o tom, kdo píše, ne.

### 4.3 Návrh

1. **`persona.md` ve vaultu** (vzor OpenClaw `SOUL.md`/`IDENTITY.md`): jméno, hlas, jazyky,
   podpis, disclosure věta pro každý kanál („— Zibby, AI asistent X“), čeho se nikdy nedotkne
   (peníze, závazky, vyjednávání). **Zápis do persona a North Star souborů je gated**
   (u OpenClaw šlo o reálný cíl perzistentní injekce).
2. **Identita odesílatele pro každý účet**: `asOperator | asAssistantBot`. Slack bot user,
   samostatná e-mailová schránka nebo alias s podpisem, GitHub app/bot. Výchozí volba pro
   nové konverzace je bot, operátorský účet jen se signaturou.
3. **Entita Kontakt** (`mozek/people/<slug>.md` + index): handly napříč kanály, vztah,
   úroveň důvěry (`vip | known | new | adversarial`), jazyk a tón, souhrn historie a otevřené
   sliby. **Úroveň důvěry kontaktu rozhoduje o tieru odpovědi.** VIP detekce podle handlu,
   ne podle substringu jména.
4. **E-mail vytáhnout z notify-only** do approval-gated draftu: správný subject a
   `In-Reply-To`/`References`, citace, podpis. Ideálně přes Gmail API/OAuth (nebo MCP),
   ne IMAP a heslo aplikace.
5. **Pipeline odpovědi**: intent → fakta z mozku, kalendáře a repa → draft s personou →
   **groundedness check** (každé faktické tvrzení musí mít zdroj, jinak downgrade) →
   send / draft k approvalu / notify-only. Auto-send nejdřív jen pro úzké třídy:
   potvrzení termínu, „mám to, podívám se“, FAQ ze znalostní báze.
6. **Ochrany**: rate limit, detekce bot-to-bot smyček a respektování auto-reply hlaviček.
7. **Kalendář read-write** (accept/decline/návrh termínu). North Star slibuje „keeps the
   calendar“, ale adaptér je dnes read-only.

---

## 5. Connectory pro aplikace třetích stran

### 5.1 Dnešní stav

- Integrace jsou **uzavřený enum 7 druhů** (`libs/contracts/src/integrations/integration.schema.ts:19-27`)
  s hardcoded registry (`channels/adapters/adapter-registry.ts:30-70`). Nový druh vyžaduje
  zásah na ~10 místech v api, contracts a web.
- **Žádný OAuth.** Jen tokeny a hesla (`credential-kind.ts`). Gmail jen přes IMAP a heslo
  aplikace, kalendář přes service account.
- MCP servery (`apps/api/src/mcp`) slouží jen agentům v bězích a nikdy kanálům.
  Connected services (`connected-services/`) jsou Chrome profily jen pro macOS.
  Marketplaces řeší pluginy Claude Code. Jsou to **tři paralelní mechanismy a žádný z nich
  není „connector“**.
- Jen polling, žádné webhooky. Operator channel se nastavuje přes curl.

### 5.2 Návrh: connector = soubor + MCP + lokální trezor

```yaml
# <data>/connectors/linear.yaml
id: linear
transport: mcp-remote # mcp-stdio | mcp-remote | native-adapter
url: https://mcp.linear.app/mcp
auth: { kind: oauth2.1, scopes: [read, write] } # token | password | oauth2.1 | none
owner: company:acme # nebo personal
capabilities:
  ingest: { tool: list_my_issues, unit: comment, scope: mine-and-mentions, every: 5m }
  send: { tool: create_comment }
tools: # tier pro každý nástroj = napojení na gates
  - { match: "list_*|get_*", tier: allow }
  - { match: "create_comment", tier: notify }
  - { match: "delete_*", tier: deny }
```

1. **Jedna abstrakce:** `ChannelAdapter` dostane implementaci `McpBackedAdapter`
   (`poll` = volání ingest toolu, `send` = send tool). Stávající nativní adaptéry zůstanou
   jako `transport: native-adapter`. Většina nových aplikací pak nebude potřebovat vlastní kód.
2. **OAuth 2.1 + PKCE + refresh** jednou v API (MCP auth spec 2025-11-25, CIMD). Tokeny
   v lokálním šifrovaném úložišti nebo keychainu, nikdy ve vaultu. Správa custody tokenů
   u hostované platformy (Composio, Pipedream) nedává smysl pro self-hosted single-operator
   systém. Composio mělo v 5/2026 bezpečnostní incident s rotací credentials (neověřeno
   z primárního zdroje). Když bude potřeba rychle hodně SaaS OAuth, jde o **Nango
   self-hosted** (auth + proxy zdarma).
   [MCP authorization spec](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization)
3. **Gateway / sandbox** pro MCP třetích stran (např. Docker MCP Gateway): centrální
   allowlist nástrojů, audit a egress. Popisy nástrojů jsou vektor injekce, takže nový server
   z MCP Registry projde lidskou revizí.
   [docs.docker.com – MCP Gateway](https://docs.docker.com/ai/mcp-catalog-and-toolkit/mcp-gateway/)
4. **UI „Connectory“**: katalog (import z MCP Registry), připojit (OAuth redirect), zdraví
   (expirace, poslední použití, rozdíl scopes), tiery nástrojů. Sloučit sem MCP servery,
   integrace i connected services. Operátor tak uvidí jedno místo místo tří.
5. **Webhooky a Socket Mode** pro Slack inbound (machinery už existuje v operator channel).

---

## 6. Upřímný názor a kam dál

**Co je skvělé.** Filozofie (soubory jako zdroj pravdy, tiery, PR jako gate), disciplína
kontraktů, bezpečnostní vrstva proti injekci, idempotence a auditovatelnost. To je vzácné
a většina open-source „agentic OS“ (OpenClaw a spol.) na tom naopak tvrdě pohořela.

**Co je špatně.**

1. **Velikost vs. agentura.** ~97k řádků API, 75 modulů a ~60 docs souborů pro jednoho
   operátora. Každá nová schopnost přišla jako nový modul s vlastním úložištěm, approval
   druhem a autonomy knobem. Výsledkem je hodně „trubek“ a málo „mozku“. Složitost konfigurace
   autonomie (dvě tabulky, strom míst, mód × buňka) je sama o sobě důvod, proč systém
   v praxi neběží autonomně: správné nastavení je těžší než ruční kliknutí.
2. **Žádná entita nevlastní priority.** Devět tickerů (`TickingWatcherBase`) jedná nezávisle.
   ZIBBY jako „komorník, který řídí“ v kódu neexistuje. Existuje jen briefing, který reportuje.
3. **Bezpečnost se řeší omezením schopností místo omezením dopadu.** Planner nemá nástroje,
   aby nemohl škodit. Správně je dát mu nástroje a hlídat dopad server-side (obálka, gates,
   vratnost). Tak to dělají Claude Code, Devin i Anthropic harnessy.

**Kam bych systém směroval (6–12 měsíců):**

1. **ZIBBY Director jako jádro.** Goal Director (kap. 2) zobecnit na trvalý „hlavní cíl“
   _Spravuj můj pracovní den_. Tickery přestanou jednat samy a jen produkují události do
   fronty. Director je třídí, rozhoduje a deleguje na workflow. Briefing je jeho výstup,
   ne další modul. Stávající pipeliny (PR automation, triage) zůstanou jako **nástroje
   a workflow**, ne jako autonomní aktéři.
2. **Autonomie = obálka + vratnost + učení.** Jeden preset, risk klasifikátor pro vratné akce,
   naučená pravidla, digest. Cíl: **< 5 rozhodnutí denně** a každé s doporučenou volbou.
3. **Komorník s identitou.** Persona, kontakty, e-mail, kalendář read-write, disclosure.
4. **Connectory jako soubory nad MCP** se sjednoceným UI. Většina integrací bez vlastního kódu.
5. **Konsolidace.** Postupně slučovat moduly, které jsou variantou stejné věci (pět PR
   approval druhů, `gaps`/`patterns`/`review-learning`/`agent-factory` jako „reflexe“, tři
   connector mechanismy) a mazat zastaralé docs. Měřítko úspěchu: méně knobů, ne víc featur.
6. **Reflexe po běhu** (vzor Hermes Agent): po každém dokončeném cíli nebo workflow navrhne
   ZIBBY diff do skillů a paměti a operátor ho schválí v dávce jednou týdně.
7. **Evaly jako first-class.** Sada cílů a konverzací s očekávaným výsledkem, puštěná při
   každé změně promptu nebo modelu. Bez nich se autonomie nedá zvyšovat s jistotou.

---

## 7. Inspirace (přehled)

| Systém                                     | Co si vzít                                                                                                                  | Zdroj                                                                                                                         |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Anthropic multi-agent research             | Opus lead + Sonnet sub-agenti, brief šablona, pravidla škálování úsilí, judge na koncový stav, plán v externí paměti         | [link](https://www.anthropic.com/engineering/multi-agent-research-system)                                                     |
| Anthropic long-running harness             | Initializer + JSON kritéria (`passes`) + progress soubor + git, jedna položka na session, end-to-end ověření                | [link](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents)                                      |
| Magentic-One (Microsoft)                   | Task ledger + progress ledger, stall counter → re-plan, max resetů                                                          | [paper](https://arxiv.org/abs/2411.04468v1)                                                                                   |
| Claude Code auto mode                      | Dvoustupňový klasifikátor, vidí jen instrukce a akci, circuit breaker 3/20                                                  | [link](https://www.anthropic.com/engineering/claude-code-auto-mode)                                                           |
| Claude Code agent teams                    | Sdílený task list, teammates si úkoly claimují (experimentální)                                                             | [docs](https://code.claude.com/docs/en/agent-teams)                                                                           |
| OpenClaw                                   | Gateway proces, `SOUL.md`/`USER.md`/`HEARTBEAT.md`, heartbeat bez tokenů, když se nic neděje. **Varování:** bezpečnostní problémy, injekce do paměťových souborů | [heartbeat docs](https://docs.openclaw.ai/pl/gateway/heartbeat), [The Register](https://www.theregister.com/2026/02/03/openclaw_security_problems/) |
| Hermes Agent (Nous)                        | Learning loop: z běhů vznikají a zlepšují se skilly, `memory.write_approval`                                                | [docs](https://hermes-agent.nousresearch.com/docs)                                                                            |
| Khoj                                       | Self-hosted second brain nad dokumenty (srovnání s mozkem)                                                                   | github.com/khoj-ai/khoj                                                                                                       |
| Lindy, Fyxer, Superhuman                   | Odpovědi jako drafty ve výchozím stavu, postupné uvolňování                                                                 | [Fyxer case study](https://openai.com/index/fyxer)                                                                            |
| HumanLayer                                 | Routing schválení přes Slack, SMS a e-mail ke konkrétním lidem                                                              | [YC](https://ycombinator.com/launches/M8e-humanlayer-human-in-the-loop-for-ai-agents-and-beyond)                              |
| MCP auth / Registry / Docker MCP Gateway   | OAuth 2.1 + CIMD, katalog serverů, sandbox a allowlist                                                                      | [spec](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization)                                         |
| Nango (self-host)                          | Auth + API proxy zdarma, když bude potřeba hodně OAuth integrací                                                            | [roundup](https://dev.to/nangohq/best-self-hosted-api-integration-platforms-for-ai-agents-42lm)                               |

Neověřeno nebo nezkoumáno do hloubky: OpenAI Agents SDK, LangGraph, CrewAI, OpenHands, Devin,
Manus, Letta, přesné počty hvězd a právní dopad čl. 50 na osobního asistenta.

---

## Příloha: klíčové soubory

- Cíle: `apps/api/src/goals/{goal-engine.service,goal-planner.service,goal-planner,goal-action-executor,goal-work-handlers,goal-facts,goal-facts-sources}.ts`,
  `libs/contracts/src/goals/`, `docs/api/goals.md`, `docs/plans/goals-mandates-spec.md`
- Runner a self-tooling: `apps/api/src/runner/claude-run-command.service.ts`,
  `apps/api/src/runner/run-mcp.controller.ts`, `apps/api/src/chat/chat-mcp.controller.ts`,
  `apps/api/src/chat/self-api/self-api.catalog.ts`, `apps/api/src/agents/orchestrator.agent.ts`
- Autonomie: `libs/contracts/src/gates/system-rules.ts`,
  `libs/contracts/src/autopilot/{autopilot.schema,autonomy-actions}.ts`,
  `libs/contracts/src/approvals/approval.schema.ts`, `docs/api/autopilot.md`
- Komunikace: `apps/api/src/channels/{notify-only-kinds,channel-triage-flow.service}.ts`,
  `apps/api/src/channels/reply-draft/reply-draft.service.ts`,
  `apps/api/src/channels/adapters/email.adapter.ts`, `apps/api/src/chat/chat-persona.ts`
- Connectory: `libs/contracts/src/integrations/integration.schema.ts`,
  `apps/api/src/channels/adapters/adapter-registry.ts`, `apps/api/src/integrations/credential-kind.ts`,
  `apps/api/src/mcp/`, `apps/api/src/connected-services/`
