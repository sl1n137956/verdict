# Verdict

See README.md for what Verdict is, how to run it, and how picks, the ledger and deploys work.

⚠️ Pushing to `main` deploys the live site when `dist/`, `worker/` or `scripts/` change.

## Chat notes (memory that travels with git)

Chats and Claude's own memory stay on one computer; `notes/` is the shared memory that `git pull` brings to the other one.

- **At the start of a chat**, read your chat's file in `notes/` (by chat title, see `notes/README.md`) before anything else.
- **When the user says "save notes"** (or "save notes, commit and push"), rewrite your file: keep it short and current, not a log. Sections: **Done**, **Next**, **Decisions & preferences** (what the user picked or rejected, with their words when they matter), **Watch out** (known problems, gotchas). Write each fact once; delete what is no longer true. No secrets, tokens or personal details.
- Each chat writes only its own file. The Command Center's "commit and push" commits `notes/` too.
