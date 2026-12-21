# Step 01 notes

Live MCP URL: https://learn-mcp-step-01.shahzaibahmed2009.workers.dev/mcp

A minimal remote MCP server on Cloudflare Workers, served over Streamable HTTP at `/mcp` with Cloudflare's stateless `createMcpHandler` and MCP SDK v2 (`@modelcontextprotocol/server` 2.4.0, the version `agents` 0.37.1 asks for). No auth yet. Two read-only tools:

- `greet`: takes a required `name` and returns a greeting.
- `get_time`: takes an optional IANA `timezone` (UTC if left out) and returns the current time, or a recoverable error for an unknown zone.

## How it fits together

- `src/index.ts` creates the MCP handler once, at module level, and passes every request to it. Nothing about a request is kept in module scope.
- `src/server.ts` is the factory the handler calls on every request: it builds a fresh `McpServer` and registers the tools.
- `src/tools/` has one file per tool, each with Zod input and output schemas.
- `cloudflare.config.ts` names the Worker `learn-mcp-step-01` and sets the compatibility date.

## Run it locally

```bash
npm install
npm run dev
```

The server listens at `http://localhost:8787/mcp` (any other path returns 404). To try it, run `npx @modelcontextprotocol/inspector`, choose **Streamable HTTP**, enter that URL, click **Connect**, then **Tools** → **List Tools**.

## Test it

```bash
npm run typecheck   # cf workers types && tsc (type-check only, no output files)
npm test            # Vitest in the Workers runtime via @cloudflare/vitest-plugin
```

The tests list the tools, send 20 concurrent `greet` calls with different names and check each reply has its own name (proof that no request state is shared), check the bad-time-zone error, and check that paths other than `/mcp` return 404.

## Deploy it

Claude runs these and I approve them:

```bash
npx cf auth login   # I approve the sign-in in the browser
npm run deploy      # cf deploy
```

The deploy prints the `workers.dev` address; the MCP URL is that address plus `/mcp`.

## Connect it

- **Claude:** claude.ai/customize/connectors → **+ Add** → **Add custom connector** → paste the URL → **Sign-in method: No sign-in** → **Add**. Turn it on in a chat under **+** → **Connectors**.
- **ChatGPT:** chatgpt.com/plugins → **+** → **Add custom MCP server** → **Server URL** → **No authentication** → **Create as a plugin**, install it, then `@` it in a chat.

## My Answers: 
1 B, 2 D, 3 A, 4 C, 5 A, 6 C, 7 B, 8 D, 9 B, 10 C, 11 D, 12 C, 13 A, 14 A, 15 D

## My Connector: 
https://learn-mcp-step-01.shahzaibahmed2009.workers.dev/mcp

## Reflection

- What I learned: How to create a minimal MCP server with tools.
- What was hard and how I got past it: I had to learn about Cloudflare Workers.
- What I will learn next on my own: How to add authentication and more features to the MCP. 
