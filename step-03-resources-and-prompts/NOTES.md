## MCP URL:
https://learn-mcp-step-03.shahzaibahmed2009.workers.dev/mcp

## PRACTICE QUESTION ANSWERS:
1 D, 2 A, 3 B, 4 A, 5 D, 6 B, 7 B, 8 C, 9 D, 10 B, 11 C, 12 B, 13 C, 14 D, 15 A,

## Prompts today, and how a skill over MCP differs

### Why MCP prompts are rarely used today

Prompts are still in the MCP spec and are not deprecated. This step's README says MCP's maintainers describe them as mostly fallen out of use. These are the likely reasons:

- **Someone has to pick them.** The spec makes prompts user-controlled. If a user doesn't know that `summarize_notes` exists, it does nothing, because the model can't choose it.
- **Each app decides how to show them.** The spec suggests slash commands but requires no particular interface, so a prompt can be easy to find in one app and missing in another.
- **They only fill in messages.** Arguments are text, and the instructions arrive all at once. A prompt can link to resources, but it has no short description that the model can use to decide when to load the rest.
- **A plain request often does the same job.** With well-described tools, "summarize this week's customer notes" already works.

### How a skill served over MCP (step 10) differs

| | `summarize_notes` prompt | A skill over MCP |
|---|---|---|
| **Who picks it** | The user, from a menu | Usually the model, by matching the task to the skill's name and description. The user can also pick it. The app may ask the user to approve it first. |
| **When it loads** | All at once, when the user runs it | In stages: a short name and description first, the full `SKILL.md` when the task needs it, and extra files only if they are used |
| **What it holds** | One message with the arguments filled in | Instructions plus optional reference files, served as resources |

### Why a skill works better across clients

- **It doesn't depend on a menu.** The model can find a skill from an ordinary request, so the user doesn't need to know its name or where the app hides it.
- **It uses a shared format.** A skill is a `SKILL.md` folder that follows the open Agent Skills format, so the same playbook can be used in apps that support skills, not only over MCP.
- **It stays with the server.** The instructions are updated along with the tools they describe, and users install nothing.

This is not universal yet. Skills over MCP is a beta extension, and an app must support it. Step 10's README says Claude has public beta support and ChatGPT has partial support (checked December 22, 2026). The tools remain the part that works most widely, so `summarize_notes` relies on them.

Sources: [MCP prompts](https://modelcontextprotocol.io/specification/2026-07-28/server/prompts), [Skills over MCP](https://modelcontextprotocol.io/extensions/skills/overview), [client support matrix](https://modelcontextprotocol.io/extensions/client-matrix), [step 10](../step-10-skills-over-mcp/README.md).

## Tool, resource or prompt? A review of this server

The question for each feature is who should decide when it is used: the model (a tool), the app or the user attaching data (a resource), or the user starting a task (a prompt).

| Feature | What it is | Why |
|---|---|---|
| `list_notes` | Tool | The model needs to look for notes in the middle of a task, and it chooses the page size and cursor. |
| `get_note` | Tool | The model decides which note to read after finding its ID. |
| `create_note` | Tool | It changes data. Resources are read-only, and a prompt only returns messages. |
| `delete_note` | Tool | It changes data and can't be undone. `destructiveHint` lets the app warn the user first. |
| `note://{id}` | Resource (template) | A note is read-only data with a fixed address, so a rep can attach the exact note they want without relying on the model to find it. |
| `summarize_notes` | Prompt | The user starts this repeated task on purpose. It returns instructions, and the model does the work with the tools. |

The list-changed notice is none of the three. It is a notification that tells listening apps to list the resources again.

**Why notes can be read in two ways.** `get_note` and `note://{id}` return the same note, but different parties control them: the model calls the tool, and the app or user attaches the resource. Both use the same `getNote` function, so they can't drift apart. The tools also keep the server useful in apps that don't show resources.

### What should move

**Nothing should move in this step.** Each feature is controlled by the right party.

- **Later, in step 10: `summarize_notes` should become a skill.** The model could then find it from an ordinary request such as "summarize this week's notes". That would replace the prompt, or the prompt could stay as a shortcut.
- **Keep `list_notes` and `get_note` as tools.** Moving them to resources only would stop the model from finding notes by itself, and would break the server in apps that don't show resources.

### One improvement that is not a move

`list_notes` can't filter by category or date, so `summarize_notes` makes the model page through every note and discard most of them. That is fine for a few notes but slow and costly for hundreds. Optional `category` and `since` inputs would shorten the replies, but KV would still have to read every key, because it can only filter by the start of a key. Step 5 replaces the notes with sales data in a relational database, where this kind of filter is a normal query, so it is not worth adding here.

## What each client showed

Tested on December 22, 2026 against the live URL.

| Client | Resources and prompts |
|---|---|
| Claude Desktop | Not shown. Hovering over the connector in the **+** menu gave nothing to pick, so I couldn't attach a note or run `summarize_notes` there. |
| claude.ai | Not tested yet. |
| ChatGPT | Not tested yet. |
| MCP Inspector (command line, run by Claude Code) | Both work. It listed and read a note at `note://{id}`, and returned the `summarize_notes` message for the `customer` tag. |

The server offers both features, so the gap appears to be in what Claude Desktop's menu shows. This is why the server keeps `list_notes` and `get_note` as tools.

## Reflection:
To write in my own words: what I learned, what was hard and how I got past it, and what I will learn next on my own.

I learned that prompts are messages with some arguments, that can be passed when user triggers them.
Resources are some static data at fixed hosted address by the server.

I was getting confused in how to trigger the prompts in claude but found that they can't be done, we can do that in our own AI App, by showing some menu to user for prompts.

I will be learning about best ways to show prompts to user.
