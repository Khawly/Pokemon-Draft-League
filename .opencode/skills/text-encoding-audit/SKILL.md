---
name: Text Encoding Audit
description: Detect and fix mojibake, replacement characters, and encoding damage in source, SQL, docs, and config files.
---

# Text Encoding Audit

Use this skill when text displays as garbage, for example `â€”`, `Ã©`, or the
replacement character `�`, or when asked to check the whole codebase for
encoding damage.

## Workflow

1. Run the scanner from the repository root:

   ```sh
   node .opencode/skills/text-encoding-audit/scripts/check-garbage-characters.mjs
   ```

   Pass a directory to scan somewhere else:

   ```sh
   node .opencode/skills/text-encoding-audit/scripts/check-garbage-characters.mjs src
   ```

2. Treat each report as a real finding. The output is `file:line:column`, a
   label, and a short excerpt.
3. Replace the damaged sequence with the intended Unicode character. Common
   repairs:
   - `â€”` → `—` (em dash)
   - `â€“` → `–` (en dash)
   - `â€™` → `’` (right single quote)
   - `â€œ` → `“` (left double quote)
   - `â€�` → `”` (right double quote)
   - `â€¦` → `…` (ellipsis)
   - `Ã©` → `é`, `Ã¨` → `è`, `Ã¡` → `á`, `Ã³` → `ó`, `Ã±` → `ñ`
   - `Â ` → a normal space
4. If a file contains the replacement character `�`, the original bytes are
   already lost. Recover the text from git history or rewrite the affected
   phrase; do not guess a character when the context is ambiguous.
5. Re-run the scanner until it reports `No garbage characters found`.

## Rules

- Only edit text files. Never rewrite images, fonts, archives, or other binary
  assets.
- Preserve intentional Unicode: `Pokémon`, em dashes, curly quotes, arrows,
  box-drawing characters, and the app's existing typography are valid.
- Do not "fix" an accented name or a mathematical symbol just because it is
  non-ASCII. The scanner reports mojibake patterns and control characters, not
  legitimate Unicode.
- Keep the file's existing line endings and formatting.
- If the damage appears in SQL or docs, fix the source migration or document and
  add a forward migration when the broken value was already deployed.

## Scope

The scanner skips `.git`, `node_modules`, `.next`, build output, coverage, and
common binary extensions. It also skips this skill's own directory so the
examples above do not report themselves.
