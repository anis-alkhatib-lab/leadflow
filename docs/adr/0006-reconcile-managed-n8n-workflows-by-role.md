# Reconcile managed n8n workflows by role

Identify managed workflows by stable ID and explicit role. The role determines credential bindings and publication dependencies. Setup checks the draft and published versions before changing the installation. It can adopt recognized predecessors and preserve layout edits. Unknown structural edits or identity collisions block automated replacement.

Keep installed IDs, encrypted credentials, history and unrelated workflows. Keep project ownership and access aligned for the report and its operator control, and publish the report first. Inspect publication after each step so reconciliation can resume after an interruption. Importing an existing workflow ID in the pinned n8n version changes its draft and deactivates the active version, so run the update in a quiesced companion and verify publication before serving traffic.
