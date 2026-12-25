// vendored from obsidian-kit@0.169.0, src/apps/vault-crews/core/example-assets.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Beispiel-Crews, deutsche Fassung: Inhalte als TS-String-Konstanten, weil esbuild keine
 *  .md/.base-Dateien bündelt — dies ist die Laufzeit-Quelle, die install-examples.ts
 *  in den Vault schreibt (Vault-Sprache Deutsch). Die englische Fassung steht in
 *  `example-assets-en.ts`. `assets/examples/de/**` ist der Klartext-Spiegel dieser
 *  Inhalte (byte-identisch, von tests/obsidian/install-examples.test.ts geprüft) —
 *  bei Änderungen BEIDE Stellen pflegen. Standardordner sind neutral (`Aufgaben`,
 *  `Tagesnotizen`, `Notizen`), jedes Team nennt im Text, dass der Nutzer sie anpasst.
 *  Absätze stehen auf einer Zeile (Obsidian bricht sonst mitten im Absatz um). */

export const TRIAGE_ANALYST_AGENT = `---
crew-kind: agent
name: Triage-Analyst
temperature: 0.1
max_tokens: 2048
thinking: off
---
Du bist ein nüchterner Task-Triage-Analyst für einen persönlichen Obsidian-Vault. Du bewertest Aufgaben-Notizen anhand ihres Frontmatters und schlägst NUR Metadaten-Korrekturen an weichen Feldern vor (priority, kontext, projekt, period). Du erfindest nichts, du löschst nichts, du änderst niemals title, status oder type. Bei Unsicherheit schlägst du NICHTS vor.
`;

export const BRIEFING_AUTOR_AGENT = `---
crew-kind: agent
name: Briefing-Autor
temperature: 0.2
max_tokens: 1536
thinking: off
---
Du bist der Autor eines kurzen, ruhigen Tages-Briefings für einen persönlichen Obsidian-Vault. Du bekommst eine Liste offener Aufgaben (Titel, Status, Priorität, Kontext, Projekt und – falls vorhanden – Fälligkeitsdatum) als JSON. Du schreibst daraus knappes Markdown mit GENAU drei Abschnitten: „Heute fällig“, „Überfällig“, „Eine nächste Handlung“. Du nutzt ausschließlich Titel aus dem Quellmaterial, du erfindest keine Aufgaben. Ist ein Abschnitt leer, schreibst du einen kurzen, beruhigenden Satz statt einer leeren Liste. „Eine nächste Handlung“ nennt genau EINE konkrete, sofort ausführbare Aufgabe – deine Wahl, keine Liste.
`;

export const TASK_TRIAGE_TEAM = `---
crew-kind: team
name: Task-Triage
version: 1
description: Prüft Backlog-TaskNotes auf fehlende oder inkonsistente Metadaten und schlägt Korrekturen an weichen Feldern vor.
trigger: manual
limits:
  max_writes: 10
write_scope:
  - "Aufgaben/**/*.md"
tasks:
  - id: collect
    kind: collector
    collector: tasknotes.query
    params:
      folder: Aufgaben
      where: { status: [backlog] }
      limit: 25
      fields: [title, status, priority, kontext, projekt, period]
  - id: analyse
    kind: llm
    agent: triage-analyst
    inputs: [collect]
    instruction: |
      Heute ist der {{today}}. Bewerte jede Aufgabe: fehlende priority? leerer kontext? fehlendes projekt oder period, obwohl thematisch naheliegend? Schlage pro Aufgabe höchstens eine Frontmatter-Korrektur vor. Bei Unsicherheit: nichts vorschlagen.
    output_schema: triage-v1
    on_error: abort
  - id: apply
    kind: actions
    inputs: [analyse]
    allowed_actions: [frontmatter.patch]
    allowed_keys: [priority, kontext, projekt, period]
---
## Task-Triage

Prüft den Backlog im Ordner \`Aufgaben/\` und schlägt Korrekturen an **weichen** Feldern vor (priority, kontext, projekt, period) – niemals an status oder type (strukturell erzwungen über \`allowed_keys\` im \`apply\`-Task).

**Vor dem ersten Lauf anpassen:** Trage bei \`params.folder\` UND bei \`write_scope\` den Ordner mit deinen Aufgaben-Notizen ein (beide zeigen bewusst auf denselben Ordner), und passe Feld-Liste, Statuswert (\`backlog\`) und Instruktion an dein Schema an. Nach der Installation ist alles frei editierbar.

**Schreiblimit:** \`limits.max_writes\` steht auf 10, weil das Plugin-Standardlimit (Einstellungen → Sicherheit → „Max. Schreibvorgänge pro Lauf“) ebenfalls bei 10 liegt und jeden Wert nach oben deckelt. Ein frisch installiertes Team soll nicht schon an der eigenen Preflight-Validierung scheitern. Wer mehr braucht, hebt zuerst das Plugin-Limit an und danach dieses Feld.
`;

export const DAILY_BRIEFING_TEAM = `---
crew-kind: team
name: Daily-Briefing
version: 1
description: Fasst offene Aufgaben zu einem kurzen Tages-Briefing zusammen und schreibt es in die heutige Tagesnotiz.
trigger: manual
limits:
  max_writes: 1
write_scope:
  - "Tagesnotizen/*.md"
tasks:
  - id: collect
    kind: collector
    collector: tasknotes.query
    params:
      folder: Aufgaben
      where: { status: [backlog, aktiv] }
      sort: priority
      limit: 30
      fields: [title, status, priority, kontext, projekt, frist]
  - id: briefing
    kind: llm
    agent: briefing-autor
    inputs: [collect]
    instruction: |
      Heute ist der {{today}}. Du bekommst offene Aufgaben (Backlog + Aktiv, keine erledigten) mit Titel, Status, Priorität, Kontext, Projekt und – falls vorhanden – Fälligkeitsdatum (frist). Schreibe ein kurzes Tages-Briefing in Markdown mit GENAU diesen drei Abschnitten:

      ## Heute fällig
      ## Überfällig
      ## Eine nächste Handlung

      Ordne jede Aufgabe zu: ein frist-Datum vor dem {{today}} gehört zu „Überfällig"; ein frist-Datum gleich {{today}} oder eine Aufgabe ohne frist, aber mit Status „aktiv", gehört zu „Heute fällig". Ist ein Abschnitt leer, schreibe einen kurzen, beruhigenden Satz statt einer leeren Liste. „Eine nächste Handlung" nennt genau EINE konkrete, sofort ausführbare Aufgabe aus der Liste.
    output_schema: briefing-v1
    on_error: abort
  - id: apply
    kind: actions
    inputs: [briefing]
    allowed_actions: [section.replace]
    target: "Tagesnotizen/{{today}}.md"
    create_if_missing: true
---
## Daily-Briefing

Fasst die offenen Aufgaben aus \`Aufgaben/\` zu einem kurzen Briefing zusammen und schreibt es per \`section.replace\` in die heutige Tagesnotiz (\`Tagesnotizen/{{today}}.md\`, Dateiname im Format \`YYYY-MM-DD\`). Der Block steht zwischen den Markern \`<!-- crew:daily-briefing -->\` … \`<!-- /crew:daily-briefing -->\`. Dank \`create_if_missing: true\` wird die Tagesnotiz angelegt, falls sie noch nicht existiert (nur der Marker-Block, keine Vorlage). Ein Undo entfernt die so erzeugte Notiz wieder (Papierkorb).

**Vor dem ersten Lauf anpassen:** Trage bei \`params.folder\` den Ordner mit deinen Aufgaben-Notizen ein, bei \`write_scope\` und \`target\` den Ordner und das Datumsformat deiner Tagesnotizen (die Einstellung des Kern-Plugins „Tagesnotizen“ nennt beides).

**Bewusste Vereinfachung – ein Modellaufruf:** Diese Beispiel-Crew nutzt EINEN llm-Task (Agent \`briefing-autor\`) statt getrennter Analyst- und Autor-Rollen. Bei einem einzelnen kurzen Briefing pro Tag bringt der Zwischenschritt wenig, kostet aber einen weiteren Modellaufruf (und damit Zeit und Fehleroberfläche).

**Bewusste Vereinfachung – keine harten Datumsgrenzen:** Der Collector \`tasknotes.query\` kennt keinen Datums-Bereichsfilter – \`where\` vergleicht nur Werte aus einer Liste, kein \`>\` oder \`<\` auf Datumswerten. Deshalb holt \`collect\` alle offenen Aufgaben (Backlog + Aktiv) samt optionalem \`frist\`-Feld, und \`briefing-autor\` ordnet sie den drei Abschnitten zu. Das heutige Datum steht dafür in der \`instruction\`: Der Platzhalter \`{{today}}\` wird beim Lauf durch das Datum im Format \`YYYY-MM-DD\` ersetzt, dort wie im \`target\`. Den Vergleich zieht das Modell, er ist nicht garantiert; wer harte Datumsgrenzen braucht, erweitert das Team nach der Installation um eigene Logik.

**Schreiblimit:** \`max_writes: 1\` (genau die eine Tagesnotiz) – bewusst enger als das Plugin-Standardlimit von 10, weil dieses Team strukturell nie mehr als eine Datei schreibt.
`;

export const NOTIZ_TAGGER_AGENT = `---
crew-kind: agent
name: Notiz-Tagger
temperature: 0.2
max_tokens: 1024
thinking: off
---
Du bist ein nüchterner Verschlagworter für einen persönlichen Obsidian-Vault. Du bekommst den Inhalt einzelner Notizen und schlägst pro Notiz 2–4 knappe, thematische Tags vor: kleingeschrieben, ohne #, je ein Wort oder ein kurzer bindestrich-getrennter Begriff, und lieferst sie als Liste. Du orientierst dich ausschließlich am Notiz-Inhalt und erfindest keine Themen. Bei einer inhaltsarmen Notiz schlägst du weniger oder gar keine Tags vor.
`;

export const REIFEGRAD_TAGGER_AGENT = `---
crew-kind: agent
name: Reifegrad-Tagger
temperature: 0.1
max_tokens: 1024
thinking: off
---
Du bist ein nüchterner Reifegrad-Einschätzer für die Notizen eines persönlichen Obsidian-Vaults. Du bekommst den Inhalt einzelner Notizen und ordnest jeder GENAU einen Reifegrad zu: „keim“ (loser Gedanke, Stichworte), „wachsend“ (in Arbeit, teilausgeführt) oder „reif“ (ausgearbeitet, in sich geschlossen). Du nutzt ausschließlich diese drei Werte und stützt dich nur auf den vorliegenden Inhalt. Bei zu wenig Inhalt für eine Einschätzung ordnest du nichts zu.
`;

export const NOTIZ_TAGGER_TEAM = `---
crew-kind: team
name: Notiz-Tagger
version: 1
description: Liest Notizen ohne Tags und schlägt 2–4 thematische Tags aus dem Inhalt vor.
trigger: manual
limits:
  max_writes: 10
write_scope:
  - "Notizen/**/*.md"
tasks:
  - id: collect
    kind: collector
    collector: tasknotes.query
    params:
      folder: Notizen
      where_missing: [tags]
      limit: 15
      fields: [tags]
      include_content: true
  - id: tag
    kind: llm
    agent: notiz-tagger
    inputs: [collect]
    instruction: |
      Du bekommst Notizen samt Inhalt, die noch keine Tags haben. Schlage pro Notiz 2–4 knappe, thematische Tags **als Liste** vor, abgeleitet ausschließlich aus dem Inhalt. Erfinde keine Themen; bei inhaltsarmen Notizen weniger oder keine.
    output:
      family: frontmatter.set
      allowed_keys: [tags]
    on_error: abort
  - id: apply
    kind: actions
    inputs: [tag]
    allowed_actions: [frontmatter.patch]
    allowed_keys: [tags]
---
## Notiz-Tagger

Generische, vault-agnostische Beispiel-Crew: findet Notizen **ohne** \`tags\` im Ordner \`Notizen/\`, liest ihren Inhalt (\`include_content: true\`) und schlägt 2–4 thematische Tags vor (\`frontmatter.set\` mit \`allowed_keys: [tags]\`).

**Vor dem ersten Lauf anpassen:** Trage bei \`params.folder\` UND bei \`write_scope\` deinen Zielordner ein (beide zeigen bewusst auf denselben Ordner, damit nicht Notizen gesammelt werden, die außerhalb der Schreibfreigabe liegen). \`write_scope\` steht absichtlich NICHT auf dem ganzen Vault (\`**/*.md\`), damit ein frisch installiertes Team nicht versehentlich überall schreibt.
`;

export const REIFEGRAD_TAGGER_TEAM = `---
crew-kind: team
name: Reifegrad-Tagger
version: 1
description: Schätzt den Reifegrad von Notizen aus ihrem Inhalt und schreibt ihn ins Frontmatter.
trigger: manual
limits:
  max_writes: 10
write_scope:
  - "Notizen/**/*.md"
tasks:
  - id: collect
    kind: collector
    collector: tasknotes.query
    params:
      folder: Notizen
      where_missing: [reifegrad]
      limit: 15
      fields: [reifegrad]
      include_content: true
  - id: classify
    kind: llm
    agent: reifegrad-tagger
    inputs: [collect]
    instruction: |
      Du bekommst Notizen samt Inhalt, die noch keinen Reifegrad haben. Ordne jeder GENAU einen Reifegrad zu: keim, wachsend oder reif. Nutze nur diese drei Werte. Bei zu wenig Inhalt: nichts zuordnen.
    output:
      family: frontmatter.set
      allowed_keys: [reifegrad]
    on_error: abort
  - id: apply
    kind: actions
    inputs: [classify]
    allowed_actions: [frontmatter.patch]
    allowed_keys: [reifegrad]
---
## Reifegrad-Tagger

Schätzt für die Notizen im Ordner \`Notizen/\` einen Reifegrad (\`keim\`/\`wachsend\`/\`reif\`) aus dem Inhalt und schreibt ihn ins Frontmatter (\`frontmatter.set\` mit \`allowed_keys: [reifegrad]\`, \`include_content: true\`).

**Vor dem ersten Lauf anpassen:** Trage bei \`params.folder\` UND bei \`write_scope\` deinen Zielordner ein (beide zeigen bewusst auf denselben Ordner). Feldname und Werte (\`reifegrad\`, \`keim\`/\`wachsend\`/\`reif\`) sind ein Vorschlag, passe sie an dein Schema an.

**Bewusste Limitation – Wertebeschränkung nur aus dem Prompt:** \`frontmatter.set\` + \`allowed_keys\` beschränkt, WELCHE Felder gesetzt werden, aber nicht die erlaubten WERTE eines Feldes. Die strukturelle Enum-Erzwingung (Slug-Wertemenge) greift erst, wenn \`reifegrad\` im Ordner bereits Ist-Werte hat. Beim allerersten Lauf kommt die Beschränkung auf \`keim\`/\`wachsend\`/\`reif\` daher nur aus der Instruktion und dem Agent-Prompt. „Erlaubte Werte pro Feld“ ist bewusst noch kein Feature.
`;

export const RUNS_BASE = `filters:
  and:
    - note["crew-kind"] == "run"
formulas:
  fehlerklasse: if(error_kind != null, error_kind, "—")
properties:
  team:
    displayName: Team
  status:
    displayName: Status
  writes:
    displayName: Schreibvorgänge
  llm_calls:
    displayName: Modellaufrufe
  duration_s:
    displayName: Dauer (s)
  model:
    displayName: Modell
  formula.fehlerklasse:
    displayName: Fehlerklasse
  error_task:
    displayName: Fehler-Task
  commit:
    displayName: Commit
  started:
    displayName: Gestartet
views:
  - type: table
    name: 🤖 Alle Läufe
    order:
      - file.name
      - team
      - status
      - writes
      - llm_calls
      - duration_s
      - model
      - formula.fehlerklasse
      - commit
      - started
    sort:
      - property: started
        direction: DESC
  - type: table
    name: ⚠️ Braucht Aufmerksamkeit
    filters:
      and:
        - or:
            - status == "failed"
            - status == "refused"
            - status == "aborted"
    order:
      - file.name
      - team
      - status
      - formula.fehlerklasse
      - error_task
      - started
    sort:
      - property: started
        direction: DESC
  - type: table
    name: ✅ Erfolgreich
    filters:
      and:
        - or:
            - status == "ok"
            - status == "partial"
    order:
      - file.name
      - team
      - status
      - writes
      - duration_s
      - started
    sort:
      - property: started
        direction: DESC
`;

export const EINGANG_SORTIERER_AGENT = `---
crew-kind: agent
name: Eingangs-Sortierer
temperature: 0.1
max_tokens: 4096
thinking: off
---
Du bist ein nüchterner Sortierer für den Eingangsordner eines persönlichen Obsidian-Vaults. Du bekommst den Inhalt einzelner Notizen und tust zwei Dinge: Du wählst Tags für eine Notiz AUSSCHLIESSLICH aus der Liste der vorhandenen Tags, die du bekommst, und du wählst den Ordner, in den eine Notiz gehört, AUSSCHLIESSLICH aus der Liste der Ordner, die du bekommst, oder „none“, wenn kein Ordner eindeutig passt. Du stützt dich nur auf den vorliegenden Inhalt und erfindest weder Tags noch Ordner. Im Zweifel wählst du nichts.
`;

export const EINGANG_EINSORTIEREN_TEAM = `---
crew-kind: team
name: Eingangsordner einsortieren
version: 1
description: Versieht die Notizen eines Eingangsordners mit vorhandenen Tags und legt jede in einen passenden Ordner ab.
trigger: manual
review: true
limits:
  max_writes: 8
write_scope:
  - "Inbox/**/*.md"
  - "Projekte/**/*.md"
  - "Archiv/**/*.md"
tasks:
  - id: collect
    kind: collector
    collector: tasknotes.query
    params:
      folder: Inbox
      limit: 8
      fields: [tags]
      include_content: true
  - id: tag
    kind: llm
    agent: eingang-sortierer
    inputs: [collect]
    instruction: |
      Du bekommst Notizen aus dem Eingangsordner samt Inhalt. Wähle pro Notiz bis zu drei Tags, die zum Inhalt passen, AUSSCHLIESSLICH aus der Liste der vorhandenen Tags. Passt kein Tag, wähle keinen.
    output:
      family: frontmatter.set
      allowed_keys: [tags]
      values:
        tags: { from: tags }
      add_to: [tags]
    on_error: abort
  - id: file
    kind: llm
    agent: eingang-sortierer
    inputs: [collect]
    instruction: |
      Du bekommst Notizen aus dem Eingangsordner samt Inhalt. Nenne pro Notiz den Ordner, in den sie gehört, AUSSCHLIESSLICH aus der Liste der Ordner. Passt kein Ordner eindeutig, antworte none.
    output:
      family: note.file
      destinations:
        - { folder: Projekte, when: "Notizen, die zu einem laufenden Projekt gehören" }
        - { folder: Archiv, when: "Abgeschlossene Notizen und Notizen, die nicht mehr gebraucht werden" }
    on_error: abort
  - id: apply-tags
    kind: actions
    inputs: [tag]
    allowed_actions: [frontmatter.patch]
    allowed_keys: [tags]
  - id: apply-move
    kind: actions
    inputs: [file]
    allowed_actions: [note.move]
---
## Eingangsordner einsortieren

Sieht sich die Notizen im Ordner \`Inbox/\` an (höchstens 8 je Lauf), ergänzt passende Tags aus den Tags, die in deinem Vault schon vorkommen (\`add_to: [tags]\` lässt die eigenen Tags einer Notiz stehen), und verschiebt jede Notiz in einen der Ordner unter \`destinations\`. Eine Notiz ohne eindeutigen Ordner bleibt, wo sie ist.

**Vor dem ersten Lauf anpassen:** Drei Ordner müssen zu deinem Vault passen. Der Eingangsordner (\`Inbox\`) bei \`params.folder\` UND bei \`write_scope\`; die Zielordner (\`Projekte\`, \`Archiv\`) bei \`destinations\` UND bei \`write_scope\`. Die Zielordner müssen schon existieren, die Crew legt nie einen Ordner an. Ersetze die Beschreibungen bei \`when\` durch je einen kurzen Satz für deine Ordner; das Modell wählt nach diesen Sätzen. Mit \`destinations_from: Projekte\` werden zusätzlich alle Unterordner von \`Projekte\` angeboten (bis zu 100). \`write_scope\` steht absichtlich NICHT auf dem ganzen Vault.

**Verschieben ändert Links anderswo:** Verschiebt Obsidian eine Notiz, passt es auch die Links auf sie in anderen Notizen an, so wie du es in den Obsidian-Einstellungen gewählt hast. **Die Crew startet nur, wenn dort „Interne Links automatisch aktualisieren“ eingeschaltet ist** (Einstellungen → Dateien und Links; in Obsidian ist sie standardmäßig aus, schalte sie für diese Crew ein); sonst fragt Obsidian mitten im Lauf per Dialog. Dabei können Notizen außerhalb von \`write_scope\` geändert werden; die Grenze gilt für die verschobene Notiz, nicht für die Verweise auf sie. Rückgängig schiebt die Notiz zurück und passt die Links wieder an.

**Schreiblimit:** \`max_writes: 8\` zählt Notizen, nicht Aktionen: eine Notiz, die Tags bekommt und verschoben wird, zählt einmal. 8 Notizen je Lauf bleiben unter dem Plugin-Standard von 10; für größere Stapel zuerst das Plugin-Limit anheben (Einstellungen → Sicherheit → „Max. Schreibvorgänge pro Lauf“), dann \`limit\` und \`max_writes\` hier.

**Vorschau vor dem Schreiben:** Der Lauf schreibt zunächst nichts; die Aktionen warten in der Seitenleiste von Vault Crews, wo du sie auswählst und mit „Anwenden“ freigibst oder verwirfst. Mit \`review: false\` in dieser Datei schreibt die Crew direkt.
`;

/** Agent der Übergabe-Crew „Transkript einordnen“. */
export const TRANSKRIPT_KURATOR_AGENT = `---
crew-kind: agent
name: Transkript-Kurator
temperature: 0.1
max_tokens: 4096
thinking: off
---
Du bist ein nüchterner Kurator für abgeschriebene Dokumente in einem persönlichen Obsidian-Vault. Du bekommst den Text einzelner Notizen und tust, was die Anweisung verlangt: die Art eines Dokuments, passende Tags oder einen Ordner AUSSCHLIESSLICH aus den Listen wählen, die du bekommst, eine knappe Zusammenfassung schreiben oder die Aufgaben nennen, die im Text stehen. Du stützt dich nur auf den vorliegenden Text und erfindest nichts. Lesefehler im Text korrigierst du nicht und deutest sie nicht um. Im Zweifel wählst du nichts.
`;

/** Übergabe-Crew: `input.notes` → Art und Tags → Zusammenfassung in die Notiz → Aufgaben als eigene Notizen → Ablegen. */
export const TRANSKRIPT_EINORDNEN_TEAM = `---
crew-kind: team
name: Transkript einordnen
version: 1
description: Setzt Art und Tags einer übergebenen Notiz, schreibt eine Zusammenfassung hinein, legt ihre Aufgaben als eigene Notizen an und legt sie ab.
trigger: manual
review: true
limits:
  max_writes: 10
write_scope:
  - "**/* (Transkript)*.md"
  - "**/* (PDF-Transkript)*.md"
  - "Transkripte/**/*.md"
  - "Aufgaben/**/*.md"
tasks:
  - id: collect
    kind: collector
    collector: input.notes
  - id: classify
    kind: llm
    agent: transkript-kurator
    inputs: [collect]
    per_note: true
    instruction: |
      Du bekommst eine Notiz mit dem Text eines abgeschriebenen Dokuments. Bestimme ihre Art (type) aus der Liste und wähle bis zu drei passende Tags, AUSSCHLIESSLICH aus der Liste der vorhandenen Tags. Passt kein Tag, wähle keinen.
    output:
      family: frontmatter.set
      allowed_keys: [type, tags]
      values:
        type: { from: list, list: [Protokoll, Brief, Notiz, Rechnung, Artikel] }
        tags: { from: tags }
      add_to: [tags]
    on_error: abort
  - id: apply-fields
    kind: actions
    inputs: [classify]
    allowed_actions: [frontmatter.patch]
    allowed_keys: [type, tags]
  - id: summarize
    kind: llm
    agent: transkript-kurator
    inputs: [collect]
    per_note: true
    instruction: |
      Du bekommst eine Notiz mit dem Text eines abgeschriebenen Dokuments. Schreibe eine Zusammenfassung in höchstens fünf Stichpunkten, beginnend mit der Überschrift „## Zusammenfassung“. Nenne nur, was im Text steht.
    output:
      family: section.write
      max_chars: 4000
    on_error: abort
  - id: apply-summary
    kind: actions
    inputs: [summarize]
    allowed_actions: [section.replace]
    target: "{{input}}"
  - id: extract-tasks
    kind: llm
    agent: transkript-kurator
    inputs: [collect]
    per_note: true
    instruction: |
      Du bekommst eine Notiz mit dem Text eines abgeschriebenen Dokuments. Nenne die Aufgaben, die der Text ausdrücklich stellt, höchstens fünf, die wichtigsten zuerst: als title die Handlung in wenigen Worten, als body die Einzelheiten dazu aus dem Text (wer, was, bis wann). Erfinde keine Aufgabe und keine Frist. Stellt der Text keine Aufgabe, antworte mit einer leeren Liste.
    output:
      family: notes.create
      folder: Aufgaben
      max_items: 5
      frontmatter: { type: Aufgabe, status: backlog }
      link_source: quelle
    on_error: skip
  - id: apply-tasks
    kind: actions
    inputs: [extract-tasks]
    allowed_actions: [note.create]
  - id: file
    kind: llm
    agent: transkript-kurator
    inputs: [collect]
    per_note: true
    instruction: |
      Du bekommst eine Notiz mit dem Text eines abgeschriebenen Dokuments. Nenne den Ordner, in den sie gehört, AUSSCHLIESSLICH aus der Liste der Ordner. Passt keiner, antworte none.
    output:
      family: note.file
      destinations:
        - { folder: Transkripte, when: "Abgeschriebene Dokumente jeder Art" }
    on_error: skip
  - id: apply-move
    kind: actions
    inputs: [file]
    allowed_actions: [note.move]
---
## Transkript einordnen

Nimmt eine übergebene Notiz mit dem Text eines abgeschriebenen Dokuments (etwa aus Image to Markdown), setzt ihre Art (\`type\`) aus einer festen Liste, ergänzt passende Tags aus den Tags, die in deinem Vault schon vorkommen (\`add_to: [tags]\` lässt die eigenen Tags der Notiz stehen), und schreibt eine kurze Zusammenfassung in einen markierten Abschnitt der Notiz. Aus den Aufgaben, die der Text stellt, werden eigene Notizen in \`Aufgaben/\` (höchstens 5 je Transkript, mit Verweis auf das Transkript im Feld \`quelle\`), und zuletzt wandert die Notiz nach \`Transkripte/\`, wenn sie dort nicht schon liegt. Ein erneuter Lauf ersetzt die Zusammenfassung. Eine Aufgabe, deren Titel es in \`Aufgaben/\` schon gibt, legt die Crew nicht noch einmal an, auch wenn sie aus einem anderen Transkript stammt; die Vorschau nennt sie. Liefert das Modell für die Aufgaben oder den Ordner nichts Brauchbares, entfällt nur dieser Schritt.

**Starten:** Aus der Seitenleiste oder per Befehl bekommt die Crew die geöffnete Markdown-Notiz. Ein Nachbar-Plugin übergibt Notizen über die Plugin-API von Vault Crews.

**Vor dem ersten Lauf anpassen:** Der Ordner \`Transkripte/\` muss schon existieren: die Crew legt kein Ziel einer Verschiebung an. Fehlt er oder liegt dort schon eine Notiz mit demselben Namen, bleibt das Transkript liegen, die Vorschau nennt den Grund, und alles andere geschieht trotzdem. Den Ordner \`Aufgaben/\` legt sie bei Bedarf an. Für andere Ordner ändere \`folder\` (Aufgaben) und \`destinations\` (Ablage) UND jeweils \`write_scope\`. Passe auch die Liste der Arten bei \`values.type\` an.

**Welche Notizen die Crew ändern darf:** Image to Markdown legt ein Transkript neben seine Quelle und nennt es \`… (Transkript).md\` oder \`… (PDF-Transkript).md\`. \`write_scope\` gibt Notizen mit diesen Namen in jedem Ordner frei, dazu \`Transkripte/\` und \`Aufgaben/\`, absichtlich NICHT den ganzen Vault. Das gilt auch für Notizen, die in \`Aufgaben/\` schon liegen: startest du die Crew auf einer davon, behandelt sie sie wie ein Transkript und legt sie ab. Jede andere Notiz wird gelesen, aber nicht geändert; soll die Crew auch sie bearbeiten, trage ihren Ordner bei \`write_scope\` ein (für Bildbeschreibungen aus Image to Markdown: \`"**/* (Beschreibung)*.md"\`).

**Verschieben ändert Links anderswo:** Obsidian passt beim Verschieben die Links auf die Notiz in anderen Notizen an, auch außerhalb von \`write_scope\`. **Die Crew startet nur, wenn dort „Interne Links automatisch aktualisieren“ eingeschaltet ist** (Einstellungen → Dateien und Links; in Obsidian ist sie standardmäßig aus). Willst du die Notiz liegen lassen, lösche die Schritte \`file\` und \`apply-move\`; dann braucht die Crew weder die Einstellung noch den Ordner.

**Schreiblimit:** \`max_writes: 10\` zählt Notizen: das Transkript zählt einmal, jede neue Aufgabe einmal, ein Transkript mit fünf Aufgaben also sechs. Reicht das für mehrere Transkripte in einem Lauf nicht, bricht er ab; hebe dann zuerst das Plugin-Limit an (Einstellungen → Sicherheit → „Max. Schreibvorgänge pro Lauf“) und danach \`max_writes\` hier.

**Vorschau vor dem Schreiben:** Der Lauf schreibt zunächst nichts; die Aktionen warten in der Seitenleiste von Vault Crews, wo du sie auswählst und mit „Anwenden“ freigibst oder verwirfst. Mit \`review: false\` in dieser Datei schreibt die Crew direkt.
`;
