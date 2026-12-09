# Konsolidace ZIBBY: kde a co sloučit (návrh k rozhodnutí)

> Stav: **návrh, nic není implementováno**. Navazuje na kap. 6 „Upřímný názor“ v
> `docs/plans/2026-12-09-goals-autonomy-strategy.md`. Výzkum byl read-only (velikosti modulů,
> grep, čtení kontraktů). Co je odhad nebo spekulace, je označeno **[odhad]**. `knip` v pracovní
> kopii není nainstalovaný (`pnpm exec knip` → „not found“), takže **mrtvé exporty nejsou změřené**;
> `knip.json` je nakonfigurovaný, stačí `pnpm add -D knip` a pustit (viz krok 0 níže).

## 1. Souhrn (top 5 podle poměru hodnota/úsilí)

| # | Konsolidace | Hodnota | Úsilí | Odhad úbytku LOC | Riziko |
|---|-------------|---------|-------|------------------|--------|
| 1 | **Docs a mrtvý kód** (drift seznam v §6, knip běh, `proposed-task`/`handoff-proposal` legacy) | střední | S | 1–3k [odhad] | nízké |
| 2 | **PR approval druhy** (`pr-review`, `pr-rebase`, `pr-address-comments`, `pr-fix-ci`, `pr-ci-rerun` → jeden `pr-action`) | vysoká (méně knobů, jeden UI) | M | 1,5–2,5k [odhad] | střední (stará approval data na disku) |
| 3 | **Jedna politika místo gates + autonomy + capabilities** (§4) | nejvyšší (přímo řeší „proč to neběží autonomně“) | L | 2–4k [odhad] | vyšší (bezpečnostní vrstva) |
| 4 | **Reflexe**: `gaps` + `patterns` + `agent-factory` + `proposals` (+ část `review-learning`) → jeden `reflection` modul | střední | M | 1–1,5k [odhad] | nízké |
| 5 | **Tickery → producenti událostí → Director** (§5) | strategická | L | spíš neutrální v LOC, velký v soudržnosti | střední |

Celkově: realisticky **−8 až −12k LOC (8–12 % API)** a hlavně **−30 až −40 % konfiguračních
knobů** (approval druhy 24 → ~12, autonomy akce + systémová pravidla → jedna tabulka).
Měřítko úspěchu je ale podle strategie počet knobů, ne LOC. Riziko celku: střední, protože
nejcitlivější část (gates) je bezpečnostní hranice; proto jde až po kroku s evaly (viz §5).

## 2. Moduly API: velikost a verdikt

Měřeno `find ... -name '*.ts' ! -name '*.test.ts' | xargs cat | wc -l` (bez testů), 2026-12-09.
Celkem 77 adresářů v `apps/api/src`.

| LOC | Modul | Verdikt |
|----:|-------|---------|
| 8447 | tasks | keep; shrink (výstupy `task-output`, PR druhy → viz C2) |
| 7843 | inbox | **shrink** (PR automatizace ~3,5k LOC v 6 souborech `inbox-*.service.ts`, viz C2) |
| 7665 | chat | keep (jádro UX); self-api katalog hlídat |
| 6370 | workflows | keep (jádro) |
| 4919 | channels | keep; absorbovat `comms`, `operator-channel` adaptéry (C6) |
| 4569 | runner | keep |
| 4394 | goals | keep; stane se základem Directora |
| 3956 | shared | keep; `TickingWatcherBase` zde |
| 3788 | memory | keep; merge `notes`, `pins` do něj (C5) |
| 2978 | roadmap | unclear: překryv s goals (C4) |
| 2471 | projects | keep |
| 2263 | operator-channel | merge do channels jako adaptér (C6) |
| 2042 | review-learning | shrink; část se stane „reflexí“ (C3) |
| 1932 | automations | keep jako „trigger“ vrstva; viz C4 |
| 1843 | agents | keep |
| 1635 | briefing | keep; stane se výstupem Directora |
| 1548 | kb | merge s memory (C5) |
| 1475 | loops | unclear: překryv s goals (C4) |
| 1167 | marketplaces | merge do „connectors/registries“ (C7) |
| 1099 | canvas | unclear (využití [spekulace] nízké) |
| 1086 | departments | keep, ale zkontrolovat překryv s teams (564) |
| 1042 | speech | keep |
| 987 | monitors | merge s project-health/project-ci (C8) |
| 910 | workspace | keep |
| 838 | autopilot | merge do `policy` (C2) |
| 824 | external-skills | merge do registries (C7) |
| 797 | budget | merge s limits/run-slots (C9) |
| 793 | integrations | keep; základ connectorů |
| 772 | self-knowledge | keep, malé |
| 762 | approvals | keep; sjednotit druhy (C1) |
| 705 | self | keep |
| 692 | gates | merge do `policy` (C2) |
| 656 | ai-providers | keep |
| 646 | machine | keep (nice-to-have podle CLAUDE.md) |
| 608 | project-health | merge (C8) |
| 568 | mcp | keep; základ connectorů (C7) |
| 564 | teams | zkontrolovat s departments |
| 523 | proposals | merge do `reflection` (C3) |
| 522 | activity | keep; sloučit s activity-view+events (C10) |
| 491 | agent-factory | merge do `reflection` (C3) |
| 483 | inventory | unclear (malé, pasivní) |
| 470 | comms | merge do channels (C6) |
| 469 | project-ci | merge (C8) |
| 465 | connected-services | merge do connectors (C7) |
| 456 | limits | merge s budget (C9) |
| 441 | security | keep |
| 413 | files | keep |
| 385 | skills | keep |
| 363 | release | unclear |
| 344 | arch | unclear |
| 330 | git-host | keep |
| 301 | todo | **delete candidate / merge do tasks** (C4) |
| 300 | gate-rules | merge do `policy` (C2) |
| 297 | slack-digest | merge do briefing (C10) |
| 270 | gaps | merge do reflection (C3) |
| 264 | web-push | keep |
| 259 | browser-live | keep |
| 235 | system | keep |
| 230 | instance-auth | keep |
| 222 | companies | keep |
| 217 | limits-resume | merge do limits (C9), ticker |
| 214 | health | keep |
| 210 | patterns | merge do reflection (C3) |
| 203 | commands | merge s quick-actions (C4) |
| 169 | notes | merge do memory (C5) |
| 153 | hooks | keep |
| 152 | artifacts | keep |
| 148 | process | keep |
| 127 | events | merge do activity (C10) |
| 109 | activity-view | merge do activity (C10) |
| 107 | registries | základ „connectors/registries“ (C7) |
| 105 | mandate | keep, malé; ověřit stav docs |
| 102 | run-slots | merge do limits (C9) |
| 88 | quick-actions | merge s commands |
| 84 | pins | merge do memory (C5) |

Web: největší `features/bridge` (10,8k) a `features/zibby` (9k) jsou větší než jakýkoli
API modul kromě tasks; **neprošly jsem je do hloubky**, viz §7. Kontrakty: `tasks` 2,1k,
`workflows` 1,3k, `goals` 0,9k.

## 3. Konsolidační clustery

### C1 / C2. Approval druhy a jedna politika (nejdůležitější)

**Zjištěno.** `ApprovalRunKindSchema` (`libs/contracts/src/approvals/approval.schema.ts:13`)
má 24 druhů včetně pěti PR variant: `pr-review`, `pr-rebase`, `pr-address-comments`, `pr-fix-ci`,
`pr-ci-rerun`. Druhy se vyskytují v 2–4 API souborech a 1–2 webových souborech každý
(grep `"pr-rebase"` apod.): `inbox/inbox-rebase.service.ts`, `inbox/inbox-fix-ci.service.ts`,
`inbox/ci-autofix.ts`, `inbox/pr-automation.service.ts`, `autopilot/autopilot.service.ts`,
`tasks/task-output.service.ts`, `workspace/workspace.service.ts`. Část druhů je mrtvá:
`proposed-task` (komentář v souboru: „producer removed in NS2 F0a … unresolvable“) a
`handoff-proposal` (LEGACY, „nothing creates it“). Druhy jsou vlastně *akce nad PR* (rebase,
rerun CI, fix CI, odpovědi na komentáře, review), ne odlišné typy rozhodnutí.

Politika je rozdělena do tří vrstev, které se navzájem odkazují:
1. `libs/contracts/src/gates/system-rules.ts` (99 řádků): 23 systémových pravidel `floor-*`
   (`ask`/`notify`/`deny`) s fallback `decision`.
2. `libs/contracts/src/autopilot/autonomy-actions.ts` (308 ř.): `AUTONOMY_ACTIONS`
   (money/git/integrations/files/agents), každá akce s `ruleIds` ukazujícími zpět na `floor-*`,
   `ACTION_OF_RULE` a `RETIRED_RULE_IDS`; úrovně `manual|semi|auto` překládané zpět na
   `ask|notify|allow` (`actionDecision`, mapa na ř. ~227–230).
3. `libs/contracts/src/autopilot/autopilot.schema.ts` (280 ř.): přepisy po firmě/týmu/projektu
   + schopnosti (review, komentáře, implementace, komunikace, CI fix).

Komentář v `system-rules.ts` sám přiznává, že `decision` je jen záložní hodnota, skutečné
rozhodnutí se počítá z autonomy akce na místě záměru. Jinými slovy: **gate rules jsou dnes
projekce autonomy tabulky**, ne samostatný zdroj pravdy; dva modely popisují totéž.

**Cílový tvar.** Viz §4: jedna tabulka `PolicyAction` + jedno rozlišení `resolvePolicy(action, place)`.
Approval druhy: `pr-*` → jeden `pr-action` s polem `action`.

**Migrace** (contract-first, soubory na disku):
1. Do kontraktu přidat `pr-action` jako *nový* druh, staré ponechat ve schématu jako read-compat
   (stejný postup jako u `proposed-task`).
2. Čtecí normalizace: při čtení souboru approvalu `pr-rebase` → `{kind:"pr-action", action:"rebase"}`.
   Žádný hromadný přepis disku; jen lazy upgrade při zápisu.
3. Producenty (`inbox-*.service.ts`) přepnout po jednom; web `features/approvals` už mapuje druhy
   na karty, přidat jednu kartu.
4. Po ~30 dnech (až dojdou pending approvaly) odstranit staré druhy z *producentů*; ze schématu až později.
5. Gates/autopilot: viz §4, migrace `gates/*.md` a autopilot JSON zůstane čitelná (viz níže).

**Riziko:** střední. Zlomené mapování `floor-*` id by rozbilo reference v activity feedu
(komentář v `system-rules.ts`: „ids kept stable: approvals and the activity feed reference them“),
proto ponechat `floor-*` aliasy. **Úsilí:** M pro druhy, L pro politiku. **Odemyká:** jednu
obrazovku „co ZIBBY smí“, evaly autonomie, risk klasifikátor.

### C3. Reflexe: `gaps`, `patterns`, `agent-factory`, `proposals`, `review-learning`

**Zjištěno.** Tři malé moduly mají *stejnou šablonu*: skenují aktivitu / telemetrii, deduplikují,
píšou návrh do vaultu a/nebo approvalu. `docs/api/agent-factory.md` to sám říká: „Sibling to
gaps.md … and patterns.md — same template“. `gaps` (270 ř.) = opakované ruční tasky → návrh
automatizace; `patterns` (210 ř.) = opakované approval rozhodnutí → návrh gate pravidla;
`agent-factory` (491 ř.) = opakovaný fallback na orchestrátor → kandidát na agenta;
`proposals` (523 ř.) = jednotná evidence návrhů (už dnes si je agent-factory zapisuje);
`review-learning` (2042 ř.) = review komentáře → pravidla (`review-rules.store.ts`,
`review-rule-flow.service.ts`, approval druh `review-rule`).

**Cíl:** jeden modul `reflection` s rozhraním `Detector { id, scan(window): Candidate[] }`,
společným úložištěm kandidátů (dnes `proposals.store`), společným approval druhem
`proposal` (nahrazuje `agent-proposal`, `review-rule`, `comms-graduation`, `routing-proposal`
tam, kde to dává smysl) a týdenní dávkou ke schválení (strategie kap. 6, bod 6).
Detektory zůstanou jako malé čisté funkce. `patterns` navíc nemá HTTP povrch („No contract or
controller exists“), je to jen automatizační cíl, takže jeho přesun je prakticky zdarma.

**Migrace:** soubory na disku (`vault/automation-gaps.md`, `agent-candidates`, review pravidla)
zůstanou nezměněné; mění se kód okolo. Postup: (1) `Detector` rozhraní + adaptér pro existující
služby, (2) přesunout vault zápisy do jednoho `ReflectionWriter`, (3) approval druhy sloučit
až po C1. **Riziko:** nízké. **Úsilí:** M. **Odemyká:** týdenní batch review místo
čtyř oddělených „návrhů“ a základ pro Hermes-styl učení.

### C4. Jednotky provedení: tasks / workflows / loops / goals / automations / roadmap / commands / quick-actions / todo

**Zjištěno.** Tyto věci jsou *různé úrovně*, ale mají podezřele překrývající se okraje:
- `roadmap` (2978 ř., ticker `roadmap-tick.service.ts`) vs. `goals` (4394 ř., `goal-engine.service.ts`):
  oba plánují sekvence práce. **[spekulace]** roadmap lze vyjádřit jako cíl s milníky.
  Ověřit, než se rozhodne: nečetl jsem plánovací logiku obou do hloubky.
- `loops` (1475) vs. goals/workflows: smyčka „opakuj do splnění“ je dnes zvláštní modul; goal engine
  má stejnou sémantiku (kritéria, `passes`). **[odhad]** kandidát na zrušení po migraci.
- `commands` (203) + `quick-actions` (88): dvě malé varianty „pojmenovaný vstup do chatu/tasku“; sloučit.
- `todo` (301): lehký seznam, který se překrývá s tasks a goals; kandidát na smazání nebo
  přesun do `notes`.
- `automations` (1932) zůstává jako „trigger“ (cron/událost → úkol); s Directorem se z něj stane
  jen jedna z fronty producentů událostí.

**Doporučení:** nic nesměrovat naslepo; **nejdřív změřit použití** (počet záznamů na disku a
poslední použití po modulech), pak rozhodnout. Rychlé výhry: `commands`+`quick-actions` (S),
`todo` (S). Velké: `roadmap`→`goals` a `loops`→`goals` (L, vyžaduje migraci dat).
**Riziko:** střední–vyšší (živá data operátora). **Odemyká:** jeden model „cíl“ jako páteř Directora.

### C5. Paměť: memory / notes / kb / pins / canvas

`memory` (3788), `kb` (1548), `notes` (169), `pins` (84), `canvas` (1099). Vše je „soubor ve
vaultu s indexem“ (Laws: files are source of truth). Doporučení: `notes` a `pins` zasunout do
`memory` jako podtypy (S). `kb` (týmové znalostní báze, registr `knowledge-bases`) ponechat
oddělené, jen sdílet čtečku vaultu (M). `canvas` **[nejasné]**: bez telemetrie použití nelze říct;
web má `features/canvas` jen 594 ř. a kontrakt 154 ř., takže jde o malý povrch, ale API strana
je 1099 ř. Označit jako „ověřit použití“. **Riziko:** nízké.

### C6. Komunikace: inbox / channels / comms / operator-channel

Název `inbox` je zavádějící: je to **PR/issue inbox** (rebase, review, fix-CI, address-comments,
issues), ne komunikace. Komunikace žije v `channels` (4919), `comms` (470) a `operator-channel`
(2263, Slack/operátorský kanál). Doporučení: (a) přejmenovat `inbox` → `pr-inbox` nebo
`delivery` (S, čistě mechanické, pozor na URL `/dashboard/inbox`); (b) `comms` (graduace
autonomie odpovědí) a `operator-channel` přesunout pod `channels` jako adaptér/politiku; (c) PR
automatizace uvnitř inboxu je kandidát na **workflow** místo pevných služeb (viz C2/§5).
**Riziko:** střední. **Úsilí:** M.

### C7. Konektory: integrations / connected-services / mcp / marketplaces / registries / external-skills

Tři mechanismy (strategie kap. 6: „tři connector mechanismy“): `integrations` (účty a
credentials, `credentials.store.ts`, `jira-client.ts`), `mcp` (+`mcp-credentials.store.ts`) a
`connected-services` (465), plus katalogy: `marketplaces` (1167), `registries` (107),
`external-skills` (824, git repa skillů). Překryv: tři úložiště credentialů/konfigurace,
tři UI sekce (`features/integrations`, `mcp`, `connected-services`, `marketplaces`, `registries`
≈ 4,7k web LOC). **Cíl:** „connector = soubor + MCP server“ s jedním UI; `marketplaces`,
`registries`, `external-skills` jako *zdroje katalogu* za jedním rozhraním `CatalogSource`.
Jira klient a kanálové adaptéry zůstanou jako kód tam, kde MCP nestačí. **Riziko:** střední
(credentials, nerozbít šifrování/uložení). **Úsilí:** L. **Odemyká:** „většina integrací bez
vlastního kódu“ (strategie).

### C8. Zdraví projektů: project-health / project-ci / monitors

Tři malé moduly (608 + 469 + 987), z toho dva tickery (`project-health-watcher.service.ts`,
`monitor-watcher.service.ts`). Všechny odpovídají na „je něco červeně a má to někdo řešit?“.
**Cíl:** jeden `monitors` modul s providery (CI, health, později Sentry), každý provider emituje
událost (viz §5). **Riziko:** nízké–střední. **Úsilí:** M.

### C9. Limity: limits / limits-resume / budget / run-slots

`limits` (456, 5h/týdenní okno), `limits-resume` (217, ticker), `budget` (797, strop na engagement
a approval `task`/`spend-past-cap`), `run-slots` (102, souběh). Všechno jsou „kolik smí běžet a
za kolik“. **Cíl:** jeden modul `capacity` (okno + rozpočet + sloty + resume). `limits-resume` je
čistě ticker, který zmizí v Directoru. **Riziko:** nízké. **Úsilí:** S–M.

### C10. Pozorovatelnost a reporty: briefing / slack-digest / activity / activity-view / events

`activity` (522) je log, `activity-view` (109) a `events` (127) jsou pohledy/SSE nad ním,
`slack-digest` (297) je druhý renderer briefingu. **Cíl:** `activity` vlastní log + view + SSE;
`briefing` vlastní všechny renderery (Slack digest jako kanál výstupu). Web má stejný vzor:
`/activity/{approvals,channels,log,pull-requests,runs}`. **Riziko:** nízké. **Úsilí:** S.

## 4. Zjednodušení konfigurace

### 4a. Approval druhy (24 → ~12 [odhad])

| Dnes | Návrh |
|------|-------|
| `pr-review`, `pr-rebase`, `pr-address-comments`, `pr-fix-ci`, `pr-ci-rerun` | `pr-action {action: review/rebase/address-comments/fix-ci/ci-rerun}` |
| `workflow-output`, `task-output`, `workflow-gate` | `output` + `gate` (`scope: workflow/task`) |
| `agent-proposal`, `review-rule`, `routing-proposal`, `comms-graduation`, `automation-dispatch` | `proposal {subject: agent/rule/routing/graduation/automation}` |
| `proposed-task`, `handoff-proposal` | smazat z producentů, ponechat read-compat 1 release |
| `agent`, `workflow-stage`, `channel`, `task`, `jira-issue`, `machine`, `goal-message`, `goal-decision`, `chat` | beze změny (každý má vlastní příjemce rozhodnutí) |

Pozn.: seznam druhů mezi řádky 60–135 jsem prošel jen podle názvů; ověřit před implementací,
že žádný druh nemá specifický payload, který se nedá nést polem `action`/`subject`.

### 4b. Jeden model politiky (vratnost × dosah)

Dnes: akce → úroveň (`manual|semi|auto`) → překlad na `ask|notify|allow|deny` → pravidlo `floor-*`.
Návrh: akce se klasifikuje **dvěma osami**, ne ručně udržovanou tabulkou 23 pravidel.

```ts
// libs/contracts/src/policy/policy.schema.ts  (náčrt, ne hotový kód)
export const ReversibilitySchema = z.enum(["reversible", "costly", "irreversible"]);
export const BlastRadiusSchema   = z.enum(["self", "project", "shared", "external"]);

export const PolicyActionSchema = z.object({
  id: z.string(),                       // "git.push", "mcp.write", "pr.merge" (zachová floor-* alias)
  reversibility: ReversibilitySchema,
  blastRadius: BlastRadiusSchema,
  neverAuto: z.boolean().default(false) // merge, deploy, payment, delete: Never-pravidla z CLAUDE.md
});

// jeden preset + volitelné přepisy po místě
export const PolicySchema = z.object({
  preset: z.enum(["cautious", "balanced", "autonomous"]),   // nahrazuje manual/semi/auto per akce
  envelope: z.object({ dailyBudgetUsd: z.number(), maxDecisionsPerDay: z.number().default(5) }),
  overrides: z.record(z.string(), z.enum(["ask", "notify", "allow", "deny"])).default({}),
  learned: z.array(LearnedRuleSchema).default([])           // výstup reflexe (C3), schvalovaný dávkově
});

// rozhodnutí = čistá funkce, testovatelná evaly
decide(action, place, policy): { decision: "allow"|"notify"|"ask"|"deny", why: string }
// matice preset × (reversibility, blastRadius) → decision; neverAuto vždy ask/deny
```

Příklad matice (**[návrh k diskusi]**): `reversible+self` = allow v každém presetu;
`reversible+project` = notify v balanced; `costly+shared` = ask; `irreversible+*` = ask
(balanced) / ask (autonomous, ale s doporučenou volbou); `neverAuto` = deny. Operátor tak
nastavuje **jeden preset a obálku** místo 23 pravidel × firma × tým × projekt.

**Migrace:** (1) generovat `PolicyAction` z existujících `AUTONOMY_ACTIONS` (každá akce dostane
dvě osy), `floor-*` id zachovat jako aliasy; (2) `resolveActionLevel` přepsat jako obal nad
`decide`, snapshot test porovná staré a nové rozhodnutí pro všechny akce × místa; (3) autopilot
JSON na disku (`defaults/companies/teams/projects`) načíst do `overrides` (jednosměrná
migrace při startu, záloha souboru); (4) UI `governance/autonomy` + `governance/gates`
(dvě stránky) spojit do jedné. **Never-pravidla a merge zůstávají beze změny** (Laws 1, 3).
**Riziko:** vyšší; mitigace snapshot testy a „stínový“ režim (nová funkce počítá, stará rozhoduje,
rozdíly do logu). **Úsilí:** L.

## 5. Cílová architektura: ZIBBY Director

```
 producenti událostí (bez rozhodování)                 Director (jeden, trvalý cíl)
 ─────────────────────────────────────                 ──────────────────────────────
 channel-watcher  ─┐                                   fronta událostí (soubory: events/*.md)
 monitors/CI/health┤                                   třídění + priorita (podle North Star)
 pr-inbox          ├─►  Event{source,kind,ref,urgency}─► rozhodnutí: ignorovat / delegovat /
 scheduler/cron    │                                    zeptat se operátora (policy.decide)
 roadmap/goal tick ┤                                   ▼
 limits-resume     ┘                                   workflow / task (existující výkonná vrstva)
                                                        ▼
                                                        briefing = výstup Directora
```

Dnešní tickery (9, všechny `extends TickingWatcherBase`): `limit-resume`, `project-health-watcher`,
`goal-engine`, `task-scheduler`, `channel-watcher`, `roadmap-tick`, `pr-automation`,
`monitor-watcher`, `automations/scheduler`. Registr zdraví (`health/watcher-health.registry.ts`)
už je jednotné místo pozorování. Plán: `TickingWatcherBase` dostane druhou variantu
`EventProducer` (`poll(): Event[]`), která *nic nevykonává*, jen zapisuje události; Director
je jediný konzument. `task-scheduler` a `goal-engine` zůstávají jako **vykonavatelé** (ne
producenti), ostatní se postupně převedou.

**Pořadí kroků (každý samostatně nasaditelný, vrací se zpět):**
0. Změřit: nainstalovat `knip`, spustit; přidat jednoduchý počet záznamů/poslední použití po modulech
   (rozhoduje u canvas/loops/roadmap/todo). **S**
1. Docs drift a mrtvý kód (§6), `commands`+`quick-actions`, `todo`. **S**
2. Evaly (strategie bod 7): sada konverzací a událostí s očekávaným rozhodnutím; bez nich se
   kroky 3–6 nedají bezpečně ověřit. **M**
3. `pr-action` a `proposal` approval druhy (C1/C3). **M**
4. Politika `decide()` ve stínovém režimu, pak přepnutí (§4b). **L**
5. `Event` kontrakt + `EventProducer`; převést `channel-watcher`, `monitors`, `project-health`,
   `limits-resume` (nejjednodušší, jen signalizují). **M**
6. Director nad `goals`: trvalý cíl „Spravuj můj pracovní den“ konzumuje frontu; briefing jako výstup. **L**
7. PR automatizace (`inbox-*.service.ts`) jako workflow volané Directorem místo vlastního tickeru. **L**

## 6. Docs drift (nalezené rozpory)

1. `docs/architecture.md:98,170` popisuje `gates/POLICY.md` jako existující, „locked“ vrstvu;
   `docs/api/gates.md:164` říká, že migrace POLICY.md a `POLICY_DIR` jsou pryč a rozhodnutí
   počítá autonomy tabulka. `docs/api/system.md:106,113` tvrdí totéž co architecture.md.
2. `docs/api/mandate.md:24` vyjmenovává modul `discovery`; adresář `apps/api/src/discovery` neexistuje
   (`docs/api/discovery.md` popisuje už jen „zbytek“ po Phase 116a a approval druh `proposed-task`,
   který nemá producenta).
3. `docs/api/approvals.md:36` zmiňuje legacy `handoff-proposal`; kód ho má jen read-only, ale
   není jasné, zda doc vysvětluje, že druhy `proposed-task`/`handoff-proposal` jsou nevyřešitelné.
4. CLAUDE.md uvádí „approval kinds“ v textu bez počtu; skutečně je 24; strategie píše „pět PR druhů“,
   což odpovídá. Doporučuji do `docs/api/approvals.md` generovanou tabulku druhů z kontraktu.
5. `docs/api/gaps.md`, `patterns.md`, `agent-factory.md`, `proposals.md`: čtyři dokumenty
   popisují jednu šablonu; po C3 sloučit do `reflection.md`.
6. CLAUDE.md zmiňuje v routingu segmenty `agents`, `commands`, `hooks`, `mcp`, `memory`, `overview`,
   `skills`, `settings`; skutečná app má `(company)/{activity,companies,dashboard,governance,knowledge,projects,system,teams,work,workforce}`.
   Sekce „Routing“ v CLAUDE.md je zastaralá (verifikováno `find apps/web/app -name page.tsx`).
7. Ověřit zbývajících ~60 docs souborů: zkontroloval jsem jen vzorek, **drift seznam je neúplný**.

Web: podezření na překrývající se trasy: `/activity/approvals` vs. `/governance/approvals`,
`/dashboard/inbox/pull-requests` vs. `/activity/pull-requests`, `/governance/patterns` vs.
`/knowledge/maintenance` (neověřeno obsahem stránek, jen názvy), `workforce/departments`
a `teams` jsou dvě hierarchie.

## 7. Co NEkonsolidovat

- **`gates` Never-pravidla a merge** (Laws 1, 3, 4): sloučit lze *model*, ne zrušit tvrdé zákazy.
  Politika se zjednoduší, bezpečnostní floor ne.
- **`security` (441)**: ochrana proti injekci je vzácná výhoda (strategie kap. 6); nesahat.
- **`runner`, `workflows`, `chat`**: jsou to jádro; velikost odpovídá odpovědnosti. Zlepšovat uvnitř, ne slučovat.
- **`kb` vs. `memory`**: týmová znalostní báze má jiné oprávnění a jinou životnost než osobní paměť;
  sdílet kód, ne model.
- **`git-host`, `ai-providers`, `speech`, `web-push`, `machine`, `browser-live`**: úzké, nezávislé
  adaptéry; sloučení by přidalo vazby, ne ubralo.
- **`goals` a `tasks`** nesloučit: cíl (záměr, kritéria) a úkol (jednotka provedení) jsou jiná úroveň.
- **`features/bridge` (10,8k) a `features/zibby` (9k) v webu**: velké, ale **nezkoumal jsem je**;
  nedoporučuji rozhodovat podle velikosti. Je to další krok výzkumu.
- **Oddělení kontraktů po doméně** (`libs/contracts/src/*`): contract-first je pravidlo projektu,
  konsolidace modulů nemá znamenat jeden obří kontrakt.

## 8. Co je potřeba rozhodnout příště

1. Souhlas s pořadím z §5 (zejména evaly před politikou)?
2. Cílový preset autonomie a obálka (`maxDecisionsPerDay`) pro §4b.
3. Smí se `roadmap`, `loops`, `todo`, `canvas` zrušit, nebo je operátor používá? (rozhodne měření z kroku 0)
4. Název a umístění Directora: nový modul `director/`, nebo nadstavba `goals`?
