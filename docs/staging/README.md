# staging

`staging-v1.yaml` gir en frontend én fast staging-app ved siden av dev. En PR
kommer dit ved å få labelen `staging`, og blir der til den er merget, lukket
eller labelen er fjernet. Da går staging tilbake til main.

## Hva staging er

- Én app per frontend: `<appnavn i dev>-staging` i dev-gcp, med én replika og
  ellers som dev.
- Felles vert for teamet:
  `https://min-side-staging.ansatt.dev.nav.no/<appens vanlige sti>`.
- Det som bygges er flettingen GitHub har laget av PR-en og main. GitHub lager
  den på nytt når PR-en får en push, eller når den er over 12 timer gammel, så
  main i bygget kan være omtrent 12 timer eldre enn nyeste main.
- Samme enhetstester og Playwright som i dev-deployen kjøres før deploy.

Staging er ikke et eget miljø. Appen bruker backendene i dev, med de samme
testbrukerne og testdataene. Workflowen deployer ingen app i dev eller prod.
Den laster opp de statiske filene fra bygget til CDN-mappen til dev-appen, som
dev og prod også leser fra. Filnavnene har innholdshash, og ingenting slettes.
Nyere main kommer ikke ut på staging av seg selv: verken en PR eller main som
ligger der, bygges på nytt når main får en push.

## Slik brukes den

1. Legg labelen `staging` på PR-en når den er klar til test.
2. Workflowen bygger PR-en flettet med main, kjører testene og deployer til
   staging-appen. PR-en får én statuskommentar som oppdateres etter hvert, med
   lenke og en ferdig linje til PO som kan limes inn i Slack.
3. Hver push til PR-en bygger og deployer på nytt. Vil du ha med nyere main,
   trykk «Update branch» på PR-en eller push en ny commit.
4. Når labelen fjernes, eller PR-en lukkes uten merge, går staging tilbake til
   main med én gang. Venter en annen PR med labelen, tar den plassen i stedet.
5. Når PR-en merges, går staging tilbake til main med pushen til main. En
   annen PR som venter med labelen, bygges ved neste push til den, «Update
   branch» eller «Run workflow».

Ved hver push til main, og hvert kvarter i arbeidstiden på hverdager, går det
i tillegg en sweep. Sweepen tar det en PR-hendelse ikke rekker over: den setter
main på staging når PR-en som lå der, er borte, og gir beskjed til PR-er med
konflikt. En sweep bygger aldri en PR.

«Run workflow» på main kan alltid brukes til å rette opp staging. Den bygger
PR-en som har plassen på nytt med flettingen GitHub har for den, eller main
hvis ingen har den. Nyere main kommer med «Update branch» eller en push, eller
når flettingen er over 12 timer gammel.

### Statuskommentaren

| Situasjon | Kommentaren starter med |
| --- | --- |
| PR-en ligger på staging | **På staging nå:** |
| En annen PR har plassen | **Staging er opptatt.** Labelen fjernes igjen. |
| PR-en er ute av staging | **Ikke lenger på staging.** |
| PR-en har konflikt med main | **Konflikt med main.** |
| Test, bygg eller deploy feilet | **Staging-bygget feilet.** |
| PR fra fork eller bot, eller ikke mot main | **Kan ikke gå på staging.** Labelen fjernes. |

Ingenting tar plassen automatisk fra en PR som har den.

### Konflikt med main

En PR med konflikt kan ikke bygges, og får en kommentar om det. GitHub starter
ingen kjøring for en PR med konflikt, så kommentaren kommer med neste sweep:
ved neste push til main, eller når tidsplanen kjører i arbeidstiden. Det kan
ta en halvtime eller mer, se «Kjente begrensninger». PR-en beholder labelen
bare så lenge staging er ledig. Når konflikten er løst og pushet, tar den
plassen hvis staging fortsatt er ledig. Har en annen PR plassen, fjerner neste
staging-kjøring labelen og skriver «Staging er opptatt». Har PR-en allerede
plassen, viser staging forrige bygg til konflikten er løst. Fjernes labelen,
eller lukkes PR-en, mens den har konflikt, går staging tilbake til main ved
neste sweep.

### Kjøreregler

- Spør den som eier PR-en før du fjerner labelen på en annens PR.
- Fjern labelen når PO er ferdig med å teste.
- Det finnes ingen tidsfrist. Plassen frigjøres bare når noen fjerner labelen
  eller PR-en merges eller lukkes.
- En backend-endring må ut i dev først og være bakoverkompatibel, fordi dev og
  staging bruker de samme backendene.

## Oppsett i en app

1. Opprett labelen:
   `gh label create staging --color 0E8A16 --description "PR-en ligger på staging-appen"`
2. Legg til `.github/workflows/staging.yaml` (se under), med egne minutter i
   cron-linjen.
3. Legg til `nais/dev-gcp/staging.yaml` (se under).
4. Vis et banner i appen når `STAGING_SLOT` er `"true"`, så det er tydelig hva
   som testes. Les variablene fra `process.env` når siden rendres, og vis
   tittelen som vanlig tekst.
5. Gi backendene som appen bruker en linje for staging: en ekstra ingress på
   staging-verten for hvert API nettleseren kaller, og
   `- application: <app>-staging` i `accessPolicy.inbound` for hver backend
   som kalles fra serveren.
6. Merge oppsettet til main. Pushen starter den første sweepen, som oppretter
   staging-appen med main, også når en PR allerede har labelen. En slik PR
   bygges ved neste push til den, «Update branch» eller «Run workflow».
   Feiler den første deployen, rett feilen og kjør «Run workflow» på main.

### Kallende workflow

```yaml
name: Staging

run-name: "Staging: ${{ github.event_name == 'pull_request' && format('pull_request {0} #{1}', github.event.action, github.event.pull_request.number) || github.event_name }}"

on:
  pull_request:
    types: [labeled, unlabeled, synchronize, reopened, closed]
  push:
    branches: [main]
  schedule:
    - cron: "7,22,37,52 5-16 * * 1-5"
  workflow_dispatch:

permissions: {}

jobs:
  staging:
    if: >-
      (github.event_name != 'pull_request' && github.ref == 'refs/heads/main') ||
      (github.event_name == 'pull_request' &&
       !(github.event.action == 'closed' && github.event.pull_request.merged) &&
       github.event.pull_request.head.repo.full_name == github.repository &&
       github.event.pull_request.user.type != 'Bot' &&
       (github.event.label.name == 'staging' ||
        (github.event.action != 'labeled' && github.event.action != 'unlabeled' &&
         contains(github.event.pull_request.labels.*.name, 'staging'))))
    permissions:
      contents: read
      id-token: write
      packages: write
      pull-requests: write
      issues: write
      deployments: write
    uses: navikt/tms-deploy/.github/workflows/staging-v1.yaml@main
    with:
      app-name: tms-eksempel
      staging-app: tms-eksempel-staging
      staging-url: https://min-side-staging.ansatt.dev.nav.no/eksempel
      display-name: Eksempel
    secrets:
      READER_TOKEN: ${{ secrets.READER_TOKEN }}
      ASTRO_KEY: ${{ secrets.ASTRO_KEY }}
      NAIS_WORKLOAD_IDENTITY_PROVIDER: ${{ secrets.NAIS_WORKLOAD_IDENTITY_PROVIDER }}
```

- Jobbens `if` har to deler. Alt annet enn `pull_request` slipper bare inn på
  main. `pull_request` slipper bare inn for en PR fra en branch i repoet, ikke
  fra en bot, og med labelen. En merget PR hoppes over, fordi pushen til main
  tar den.
- Tillatelsene står på jobben, og kalleren må gi alle seks, fordi en kalt
  workflow bare kan beholde eller senke dem.
- De tre secretene sendes ved navn. Bare `READER_TOKEN` er påkrevd.
  `ASTRO_KEY` og `NAIS_WORKLOAD_IDENTITY_PROVIDER` kan være tomme, som i
  dokumentarkiv. Der henter nais/login oppsettet til Nais selv.
- `run-name` viser hendelsen i kjørelisten, så sweeper er lette å skille fra
  PR-kjøringer.
- Cron-linjen er i UTC: `5-16` er mellom kl. 06 og 18 norsk tid om vinteren, og
  mellom 07 og 19 om sommeren. Hver frontend velger egne minutter, så ikke alle
  sweepene starter samtidig. Dokumentarkiv bruker minuttene `7,22,37,52`,
  utkast `2,17,32,47`, utbetalingsoversikt `4,19,34,49` og personopplysninger
  `12,27,42,57`.
- Feiler en sweep fra tidsplanen, varsler GitHub den som sist endret
  cron-linjen på main. Er endringen merget gjennom merge queue, står
  `github-merge-queue[bot]` som actor, og da blir trolig ingen varslet.
  Ifølge GitHub kan en person ta over varslene ved å slå workflowen av og på
  igjen under Actions.

Filen må ligge på main før en PR får labelen. En PR som var åpen før filen kom
på main, kan trenge «Update branch» eller en push før labelen virker, fordi
GitHub kjører workflowen fra flettingen til PR-en. Ikke bruk jobben som påkrevd
sjekk.

### Nais-manifest

`nais/dev-gcp/staging.yaml` er en kopi av `nais/dev-gcp/nais.yaml` med disse
forskjellene:

```yaml
# Staging-slotten (se navikt/tms-deploy docs/staging). Hold i takt med nais.yaml.
metadata:
  name: tms-eksempel-staging
spec:
  ingresses:
    - "https://min-side-staging.ansatt.dev.nav.no/eksempel"
  replicas:
    min: 1
    max: 1
  env:
    - name: STAGING_SLOT
      value: "true"
    - name: STAGING_PR
      value: "{{ stagingPr }}"
    - name: STAGING_TITLE
      value: "{{ stagingTitle }}"
    - name: STAGING_PR_URL
      value: "{{ stagingPrUrl }}"
    - name: STAGING_BUILT_AT
      value: "{{ stagingBuiltAt }}"
    - name: STAGING_MAIN_SHA
      value: "{{ stagingMainSha }}"
    - name: STAGING_ORIGIN
      value: "https://min-side-staging.ansatt.dev.nav.no"
```

Legg også denne linjen øverst i `nais/dev-gcp/nais.yaml`:
`# Endrer du denne, endre også nais/dev-gcp/staging.yaml.`

Manifestet leses fra koden som bygges, og får disse variablene:

| Variabel | Innhold |
| --- | --- |
| `image` | Imaget som ble bygget |
| `version` | Commiten som ble bygget |
| `stagingPr` | PR-nummeret, tomt når staging viser main |
| `stagingTitle` | PR-tittelen som base64url (UTF-8, uten padding), tom når staging viser main |
| `stagingPrUrl` | Lenke til PR-en, tom når staging viser main |
| `stagingBuiltAt` | Tidspunktet for bygget (ISO 8601) |
| `stagingMainSha` | Main-commiten bygget er flettet med, sju tegn |
| `stagingHeadSha` | PR-ens siste commit, sju tegn, tom når staging viser main |

## Inputs

| Input | Påkrevd | Standard | Beskrivelse |
| --- | --- | --- | --- |
| `app-name` | Ja | | Appnavnet i dev. Brukes bare som CDN-destinasjon |
| `staging-app` | Ja | | Nais-appnavnet til staging-appen, brukt i kommentarene |
| `staging-url` | Ja | | Adressen PO åpner |
| `display-name` | Ja | | Appnavnet i linjen til PO |
| `manifest` | Nei | `nais/dev-gcp/staging.yaml` | Nais-manifestet til staging-appen |
| `label` | Nei | `staging` | Labelen som styrer staging |
| `node-version` | Nei | `24` | Node-versjon |
| `pnpm-version` | Nei | `10` | pnpm-versjon |
| `run-playwright` | Nei | `true` | Installer Chromium og kjør Playwright |
| `minimum-release-age` | Nei | `10080` | Minste pakkealder i minutter |

Secrets og variabler er de samme som for
[astro-deploy](../astro-deploy/README.md): `READER_TOKEN`, `ASTRO_KEY`,
`NAIS_WORKLOAD_IDENTITY_PROVIDER` og variabelen `NAIS_MANAGEMENT_PROJECT_ID`.
Kalleren sender de tre secretene ved navn, som i eksemplet over. Variabelen
leser workflowen selv.

Statiske ressurser lastes opp til CDN-mappen til dev-appen (`app-name`), fordi
appene peker `assetsPrefix` dit. Staging skal aldri ha egen CDN-destinasjon, og
opplastingen sletter aldri filer: prod leser fra samme mappe.

## Hendelser og tilgang

| Hendelse | Kjører på | Hva kjøringen gjør |
| --- | --- | --- |
| `pull_request` (`labeled`, `synchronize`, `reopened`) | Flettingen til PR-en | Bygger PR-en som har plassen, eller main. Fjerner labelen på en PR som kommer i tillegg |
| `pull_request` (`unlabeled`, `closed` uten merge) | Flettingen til PR-en | Frigjør plassen med én gang: bygger main, eller PR-en som nå skal ha plassen |
| `push` til main | main | Sweep |
| `schedule` | main | Sweep |
| `workflow_dispatch` på main | main | Bygger PR-en som har plassen, eller main |

Alle andre hendelser avvises: kjøringen stopper før noe er endret. En merget
PR hoppes over av kallerens `if`, fordi pushen til main dekker den.

- En sweep bygger aldri PR-kode. Den setter main på staging når PR-en som lå
  der, er borte, og skriver konfliktkommentarer. Den fjerner labelen på en PR
  som ikke kan gå på staging, og på en PR som har kommet i tillegg til den som
  ligger på staging.
- Bare PR-er fra en branch i samme repo, mot main og ikke fra bots, kan bygges.
  Kallerens `if` sjekker at PR-en kommer fra en branch i repoet og ikke er fra
  en bot. Det samme, og at PR-en går mot main, sjekkes når workflowen velger
  PR, og én gang til rett før koden sjekkes ut.
- Koden workflowen selv kjører, hentes fra tms-deploy på samme commit som
  workflow-filen, ikke fra app-repoet.
- Alle kjøringer i et repo deler gruppen `staging-<repo>`. Én kjører om gangen,
  og en kjøring som har startet, avbrytes ikke. De andre venter i kø i den
  rekkefølgen de kom.
- Actions-cachen og signeringssteget er bare på når kjøringen bygger main,
  eller når en `pull_request`-kjøring bygger sin egen PR. Bygger en kjøring en
  annen PR («Run workflow», eller en `pull_request`-kjøring der plassen går
  til en annen PR), er begge av. PR-bygg havner dermed ikke i cachene til
  main, som alle kjøringer kan hente fra, og ikke i cachen til en annen PR.
  Bygger en `pull_request`-kjøring main når plassen frigjøres, bruker den
  cachen til sin egen PR, den samme som byggene av den PR-en har lagret i.
- Workflowen har ingen tillatelser på toppnivå. Jobben har de seks den
  trenger, og får bare de tre secretene kalleren sender.
- Hva som ligger på staging, leses fra siste vellykkede deployment til miljøet
  `staging` på GitHub. Miljøet skal ikke ha beskyttelsesregler.

## Vedlikehold

Koden workflowen kjører, ligger i `staging/` og testes med
`node --test "staging/*.test.mjs"`. Globben må stå i anførselstegn, så Node
utvider den selv. Et mappenavn som argument virker ikke på Node 24.

`staging/workflow.test.mjs` leser workflow-filene og denne siden som tekst, og
sjekker blant annet tillatelsene, secretene, køen og reglene for cache. Derfor
kjører `test-staging.yaml` også når noe under `.github/` eller `docs/staging/`
endres.

Disse valgene bør ikke endres uten å vite hvorfor de er der:

- Verktøyene sjekkes ut fra `job.workflow_repository` på `job.workflow_sha`,
  altså samme commit som workflow-filen. Da hører logikken og workflow-filen
  alltid sammen, og koden i app-repoet eller i PR-en kan ikke bytte den ut ved
  utsjekkingen. Er en av de to verdiene tom, stopper kjøringen, fordi checkout
  ellers ville falt tilbake til app-repoet. Verktøyene kopieres til
  `RUNNER_TEMP`, fordi utsjekkingen av appen tømmer arbeidsmappen. PR-koden
  som bygges senere i jobben, kan likevel endre kopien, se «Kjente
  begrensninger».
- Checkout-stegene har `persist-credentials: false`. Da blir ikke tokenet til
  jobben liggende i git-oppsettet, der koden som bygges kunne lest det.
- En sweep er en kjøring fra `push` eller `schedule`. PR-kode bygges bare i
  `pull_request`-kjøringer og av «Run workflow». Reglene ligger i
  `staging/decide.mjs`:
  - En sweep gir aldri en PR som mål, og setter aldri main på en plass der
    PR-en som har den, er bygget med sin siste commit.
  - Er PR-en som lå på staging, borte (merget, lukket eller uten label), eller
    ligger det ingenting der, deployer sweepen main.
  - En sweep kan la staging stå selv om den er bak, i to tilfeller: PR-en som
    ligger der, har fått én eller flere pusher som ikke er bygget, eller main
    ligger der mens en PR med labelen som kan bygges, ikke er bygget ennå. I
    begge hører bygget til en `pull_request`-kjøring eller «Run workflow».
  - En sweep fjerner labelen på en PR som har kommet i tillegg, bare når PR-en
    som har plassen, er den som faktisk ligger på staging.
  - En `pull_request`-kjøring eller «Run workflow» gjør én av tre ting:
    deployer det staging skal vise, feiler før noen label er fjernet, eller lar
    en PR med konflikt beholde plassen med en kommentar.
- Steget som bestemmer hva staging skal vise, gir outputen `own-build`. Den er
  `true` når kjøringen bygger main, eller når en `pull_request`-kjøring bygger
  sin egen PR. Ellers er den `false`, også for alle PR-bygg fra «Run
  workflow». pnpm-cachen (`cache`), Docker-cachen (`no_cache`) og
  signeringssteget (`salsa`, som har egne cacher) er bare på når den er
  `true`. En kjøring lagrer i cachen til sin egen ref: bygget en kjøring på
  main en PR med cachen på, ville PR-koden havnet i cachene til main, som alle
  kjøringer kan hente fra, og bygget en PR-kjøring en annen PR, ville den
  havnet i cachen til feil PR. Et bygg av main i en `pull_request`-kjøring
  bruker av samme grunn cachen til den PR-ens ref, den samme som byggene av
  PR-en har lagret i. `package-manager-cache: false` står alltid, så
  setup-node ikke skrur på cache selv når `package.json` i en PR oppgir npm.
- Sjekken rett før utsjekking, `staging/guard.mjs`, står alene. Den importerer
  ingen annen modul og deler ingen kode med logikken som valgte PR-en. Alt den
  vet om PR-en, kommer fra én fersk lesing, og det den ikke kan bekrefte,
  stopper kjøringen. Den slipper bare gjennom `pull_request` og
  `workflow_dispatch`, og stegene har ingen betingelse på hendelsen. En sweep
  som likevel fikk en PR som mål, feiler derfor før utsjekkingen i stedet for
  å bli hoppet over.
- Gruppen `staging-<repo>` ligger på jobben i tms-deploy og ikke hos kalleren,
  så en kjøring kalleren hopper over, aldri går inn i den. Gruppen har
  `queue: max`. Uten den holder en gruppe bare på én ventende kjøring, og en
  ny kjøring avbryter den som venter. Sweeper, PR-hendelser og «Run workflow»
  deler gruppen, så en sweep som ikke skal gjøre noe, kunne da tatt plassen
  til en kjøring som skulle bygge. Med `queue: max` venter alle i rekkefølgen
  de kom.
- Tillatelsene står på jobben og ikke øverst i filen. Workflowen har
  `permissions: {}` øverst, så en ny jobb ikke får noe uten å be om det.
- Workflowen tar imot tre navngitte secrets: `READER_TOKEN`, `ASTRO_KEY` og
  `NAIS_WORKLOAD_IDENTITY_PROVIDER`. Da får den ikke resten av secretene i
  app-repoet. Bare `READER_TOKEN` er påkrevd, fordi de to andre kan være
  tomme, som i dokumentarkiv.
- Bare tall, sha-er og faste ord går videre som step outputs. Resten av
  beslutningen ligger i en fil, så ingenting PR-forfatteren styrer, havner i
  et workflow-uttrykk.
- Usikker tilstand stopper kjøringen. Mangler et felt, eller har GitHub ikke
  regnet ut flettingen ennå, feiler kjøringen i stedet for å gjette. Det samme
  skjer når PR-en har endret seg, eller GitHub har laget flettingen på nytt,
  mellom beslutningen og utsjekkingen. Unntaket er en sweep: har GitHub ikke
  regnet ut flettingen til en PR med labelen, feiler ikke sweepen, og den
  verken bygger eller frigjør plassen på grunn av den PR-en. En label ved
  siden av PR-en som ligger på staging, blir fortsatt fjernet. PR-hendelser og
  «Run workflow» feiler fortsatt med «prøv igjen».
- GitHub starter ingen `pull_request`-kjøring for en PR med konflikt. Derfor
  er det sweepen som skriver konfliktkommentaren når en slik PR får labelen,
  og sweepen som frigjør plassen når en PR med konflikt mister labelen eller
  lukkes.
- Filen med deploy-variabler lages etter at imaget er bygget, så den aldri
  havner i imaget.
- Statuser som ikke er `success`, sendes med `auto_inactive: false`. Bare en
  vellykket deploy gjør de forrige inaktive, så siste vellykkede deployment er
  den som ligger på staging.
- Lesingen av hva som ligger på staging, ser bare på de 20 nyeste
  deployment-oppføringene. En frigjøring som feiler i deploy-steget, prøves på
  nytt i hver sweep og legger igjen en ny oppføring hver gang, og taket
  holder antall kall per kjøring nede. Ligger det ingen vellykket oppføring
  blant de 20 nyeste, eller har ingen deploy til staging lyktes ennå, feiler
  sweeper og PR-kjøringer med beskjed om å prøve igjen med «Run workflow».
  «Run workflow» virker også da: den regner staging som tom og bygger på nytt.
  Da får PR-en med eldst label plassen, og kommentaren på PR-en som lå på
  staging, oppdateres ikke.
- `.github/actionlint.yaml` ignorerer to meldinger, bare i `staging-v1.yaml`:
  at `job.workflow_repository` og `job.workflow_sha` ikke finnes, og at `queue`
  er en ukjent nøkkel under `concurrency`. actionlint 1.7.7 kjenner ikke de to
  feltene, som GitHub setter for gjenbrukbare workflows, og heller ikke
  `queue`.

## Kjente begrensninger

- Staging bruker backendene i dev. En PR som trenger en backend-endring,
  virker først når endringen er i dev.
- Lenker fra staging til andre apper går til dev.
- Staging-manifestet er en kopi og kan komme i utakt med dev-manifestet.
- Står staging på main, følger den ikke med når main får nye commits.
- GitHub slår av tidsplanlagte workflows i et offentlig repo etter 60 dager
  uten aktivitet. Da kjører sweepene bare ved push til main, til noen slår
  tidsplanen på igjen under Actions.
- En PR med konflikt som har plassen og mister labelen eller lukkes, og
  konfliktkommentaren på en PR som nettopp har fått labelen, venter på neste
  sweep. I arbeidstiden er det som regel opptil et kvarter, men GitHub
  forsinker kjøringer fra tidsplanen og hopper ofte over noen, så det kan bli
  en halvtime eller mer. Utenfor arbeidstiden er det neste push til main eller
  «Run workflow».
- En PR med labelen der PR-ens egen kjøring feilet eller aldri startet, blir
  stående med labelen uten å være bygget. Det eneste tegnet er en rød kjøring.
  Den bygges ved neste push til den, «Update branch» eller «Run workflow».
- Står staging på main mens en PR med labelen venter på sitt eget bygg
  (kjøringen feilet eller startet aldri), får en annen PR med labelen og
  konflikt med main ingen beskjed fra en sweep: verken konfliktkommentaren
  eller «Staging er opptatt», og labelen blir stående. GitHub starter heller
  ingen `pull_request`-kjøring for en PR med konflikt. Slik er det til PR-en
  som venter, er bygget, eller noen bruker «Run workflow».
- En PR som var åpen før kalleren ble endret, kjører den gamle kalleren til
  GitHub lager flettingen på nytt: ved en push, når main har flyttet seg, eller
  etter 12 timer. Etter overgangen fra den forrige utgaven kjører en slik PR
  den gamle koden fra branchen `staging-v1`, uten `queue: max`, i samme gruppe.
- En PR-forfatter kan endre kalleren i sin egen PR. Kallerens `if` er en måte
  å hoppe over kjøringer på, ikke en sikkerhetsgrense. Nais godkjenner en
  deploy ut fra hvilket repo den kommer fra, så ingen endring i workflowen
  stopper en som kan pushe til repoet. Det må løses i Nais, ikke her.
- Bygg og deploy er én jobb. PR-koden (install, tester, bygg) kjører før
  stegene som deployer og skriver resultatet, og kan endre staging-koden i
  `RUNNER_TEMP` som de stegene kjører med tokenet til jobben. I et bygg fra
  «Run workflow» kjører PR-koden i en jobb på main, og kan da i prinsippet
  skrive til cachen til main med runnerens token, selv om cache-stegene er
  av. Begge deler krever skrivetilgang til repoet, fordi bare PR-er fra en
  branch i repoet bygges.
- En frigjøring som feiler før den når deploy-steget, lager ingen
  deployment-oppføring. Den prøves på nytt i hver sweep, med en rød kjøring
  hver gang.
- Telemetri og analyse fra staging registreres som dev.
- Dokumentarkiv: valget av hvem man representerer deles med dev per bruker.
- Utkast: brødsmulen og lenken på feilsiden går til Min side på dev.
- Personopplysninger: brødsmulen «Personopplysninger» går til dev.
- Personopplysninger: «endre kontonummer» sender til dev-hosten, så lagringen
  ender på dev-appen.
- Personopplysninger: innlogging på nytt fra nettleseren er ikke bekreftet på
  staging.
- Utbetalingsoversikt: navnet i utskriftshodet mangler, fordi PDL ikke slipper
  inn staging-appen.
