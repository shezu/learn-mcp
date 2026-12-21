# Bad tool vs good tool: `note` vs `create_note`

`src/tools/bad/note-bad.ts` is a deliberately bad version of `src/tools/create-note.ts`. Both save a note to the same KV namespace. The bad one isn't registered in `server.ts`, so it never reaches a client.

The model chooses a tool and fills in its arguments by reading only the tool's name, description and input schema. It never sees the code. Everything below follows from that.

| | Bad: `note` | Good: `create_note` |
|---|---|---|
| Name | `note`, a noun that could mean list, read, create or delete | `create_note`, a verb plus an object that says exactly one action |
| Description | None | Says what the tool does, what it returns, and when to use it ("write down, save, remember…"). Also warns that each call makes a new note |
| Input schema | One free-text `data` string, with no limits and no `.describe()` | `title` (1 to 120 characters), `body` (1 to 5,000), and `category` from a fixed enum with a default. Every field has a description and an example |
| Annotations | None, so hosts assume the worst: it might destroy data | `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false`, `openWorldHint: false` |
| Result | `"ok"`, with no ID and no structured content | A text summary plus `structuredContent` with the new note and its ID, checked by an `outputSchema` |
| Errors | Anything goes in, so nothing can be caught | Bad input is rejected with an error that names the field. Store failures return a next step |

## Why the good version gets called correctly more often

1. **It gets picked for the right requests.** When a user says "jot down that Hassan Traders wants 40 cartons", the model matches those words against tool names and descriptions. "create_note" plus "write down, save, remember" is a direct match. With `note` and no description, the model has to guess, and with sibling tools such as `list_notes` around it may pick the wrong one or none at all.
2. **It gets the right arguments.** Separate `title`, `body` and `category` fields, each described, tell the model exactly how to split the request. A single `data` string leaves the format to chance, so the server has to guess it back (the first line becomes the title), and different calls come out differently.
3. **Mistakes come back as fixable errors.** Tight limits and an enum mean a bad call is rejected with a message such as "category: Invalid option: expected one of …", and the model corrects it. The loose schema accepts anything, so a bad note is saved silently.
4. **The next call works too.** `create_note` returns the new ID, so "now delete that note" can go straight to `delete_note`. After `"ok"` the model has no ID, and has to list and guess.
5. **The host treats it correctly.** With no annotations, hosts must assume the worst, so even harmless calls may ask the user for confirmation. With the right hints, Claude and ChatGPT know this tool writes data but doesn't destroy any.

In short, a tool's name, description and schema are a prompt written for the model. The good version gives the model what it needs to choose the tool and fill it in. The bad version makes it guess at every step.
