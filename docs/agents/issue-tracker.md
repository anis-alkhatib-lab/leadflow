# Local Markdown issue tracker

Issues and specs live in `.scratch/`, with one directory per feature.

- Save the spec at `.scratch/<feature>/spec.md`.
- Save each implementation ticket in `.scratch/<feature>/issues/<NN>-<slug>.md`, numbered from `01`.
- Record triage with a `Status:` line near the top using the [triage labels](triage-labels.md).
- Append discussion under `## Comments` at the bottom of the ticket.

When a skill publishes a spec or issue, create the file at the appropriate path and create parent directories as needed. When a skill fetches a ticket, use the path or match its number in the current feature directory.

## Wayfinding

- Use `.scratch/<effort>/map.md` for the map and `.scratch/<effort>/issues/<NN>-<slug>.md` for child tickets.
- Write the question in the ticket body. Record its `Type:` as `research`, `prototype`, `grilling`, or `task`.
- List dependencies as `Blocked by: NN, NN`. A ticket is unblocked when every listed ticket is resolved.
- Pick the lowest-numbered open, unblocked, unclaimed ticket. Save `Status: claimed` before starting work.
- Record the result under `## Answer`, set `Status: resolved`, and add a short summary and link under `## Decisions so far` in the map.
