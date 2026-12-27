# carta-mcp

A local MCP server that lets an AI app control CARTA: Claude Desktop, the ChatGPT desktop app or
Google Antigravity. The AI writes JavaScript snippets, and the server runs them in the CARTA page
through CARTA's scripting interface. It works with a released CARTA (tested with 6.0.0).

The server follows the CARTA that is installed, so CARTA.app can upgrade at any time. `api/` holds
the functions that the AI can look up, one list for each CARTA version. For a new version, the server
makes the list from the `v<version>` tag in `../carta-frontend`. If the clone does not have the tag
yet, the server uses its newest list and says so. To get new tags:

```bash
git -C ../carta-frontend fetch --tags
```

## Install

You need Node.js 22.18 or later, which runs TypeScript without a build step. In this folder, run:

```bash
npm ci
```

Then add the server to the app that you use. In the examples, replace both paths with your own.
`which node` gives the first one. Use full paths, because these apps may not have your shell's `PATH`.

### Claude Desktop

Add this to `~/Library/Application Support/Claude/claude_desktop_config.json`, and restart Claude
Desktop. If the file already has `mcpServers`, add only the `carta` entry to it.

```json
{
  "mcpServers": {
    "carta": {
      "command": "/absolute/path/to/node",
      "args": ["/absolute/path/to/carta-mcp/server.mjs"]
    }
  }
}
```

### ChatGPT

Use the ChatGPT desktop app. ChatGPT on the web does not read this configuration, so it cannot use
the server.

Add this to `~/.codex/config.toml`, and restart the app. Codex CLI and the Codex IDE extension use
the same file.

```toml
[mcp_servers.carta]
command = "/absolute/path/to/node"
args = ["/absolute/path/to/carta-mcp/server.mjs"]
startup_timeout_sec = 30
tool_timeout_sec = 180
default_tools_approval_mode = "prompt"
```

- `tool_timeout_sec` is 60 by default, which is too short for a long snippet.
- `"prompt"` makes the app ask before each tool call. See [Safety](#safety).

You can also add it in the app, in **Settings > MCP servers > Add server**, as a **STDIO** server.
Then add the last three lines above to the file. See the
[OpenAI documentation](https://developers.openai.com/codex/mcp).

### Antigravity

Add this to `~/.gemini/config/mcp_config.json`. If the file already has `mcpServers`, add only the
`carta` entry to it.

```json
{
  "mcpServers": {
    "carta": {
      "command": "/absolute/path/to/node",
      "args": ["/absolute/path/to/carta-mcp/server.mjs"]
    }
  }
}
```

To find the file from the app, open **Plugins > Installed > MCP Servers** and click **Copy Config
File Path**. In the IDE, open the **…** menu of the agent panel, then **MCP Servers > Manage MCP
Servers > View raw config**. To load the change, restart the server from its **⋮** menu, or restart
Antigravity. Antigravity asks before it uses an MCP tool, unless you change its permissions. See the
[Antigravity documentation](https://antigravity.google/docs/mcp/).

### Try it

Ask, with a folder and an image of your own:

```text
Start CARTA in /path/to/images, open image.fits, go to channel 40 and use the viridis colormap.
```

## Tools

| Tool | What it does |
|---|---|
| `carta_start` | Starts CARTA and opens it in the browser |
| `carta_stop` | Stops that CARTA |
| `carta_builds` | Lists the backend and frontend builds that can be tested |
| `carta_connect` | Uses a CARTA that is already open |
| `carta_run` | Runs a snippet, and gives back its return value or error |
| `carta_api` | Gives tested examples, and finds function names without reading the frontend source |
| `carta_view` | Gives the AI a small picture of the image view |

CARTA stops when the AI app stops the server, such as when it quits, if `carta_start` started it. Reloading the page is fine.

## Recipes

`recipes.ts` holds short examples for tasks that need several steps, such as a moment map or the
statistics of a region. `carta_api` gives the one that fits, before the function names, so the AI
needs fewer tries. To add one, write a snippet that runs as it is, with the words that people use for
the task, and add a check of its result to `test/recipes.ts`. Run that test after a CARTA upgrade.

## Pop-out windows

Give `carta_start` a `popout`, such as `spectral-profiler`, to open that widget in its own window
without an address bar. The main window stays in view, with only the image viewer in it. For example:
"Start CARTA and show the spectral profiler in a pop-out window."

- It needs Google Chrome or another Chromium browser. CARTA opens in a Chrome of its own, with a
  temporary profile, so your tabs and settings are not used.
- Call `carta_start` with another `popout` to add a window. With `image-view`, it opens only the main
  window, and you can add pop-out windows later.
- Closing a pop-out window puts its widget back in the main window.
- The layout is for this session only. Your saved layouts and preferences stay as they are, but
  CARTA does not change the layout when you open a file, even if your preferences ask for it.
- The main window draws the pop-out windows, so it cannot be headless. You can minimize it, but
  closing it stops CARTA. When you close the last pop-out window, a minimized main window comes back.
- Dialogs, alerts and widget settings open in the main window. With a frontend that has
  `app.dialogStore.popOutDialog` and `app.widgetsStore.popOutSettings`, Claude can show a dialog or
  the settings of a widget in its own window.
- The widgets need a frontend that has `app.widgetsStore.popOutWidget`. CARTA 6.0 does not have it.

## Testing branches

`carta_start` takes a `backend` and a `frontend`: a branch, the folder name of a worktree, a link
such as `dev-current`, or a part of a name that fits only one build. Without them it uses the
installed CARTA, or the frontend of `CARTA_FRONTEND`. You can combine any two, such as an installed
backend with a frontend branch.

It finds the clones `../carta-backend` and `../carta-frontend`, and their git worktrees. It uses
builds that exist, and does not build anything. It says when a build is older than the last commit.
While CARTA runs, a file in the `.in-use/` folder of each chosen build tells others not to rebuild it.

## Settings

Optional environment variables. In JSON, add them to the `carta` entry as
`"env": {"CARTA_ALLOW_WRITE": "1"}`. In `config.toml`, add a table:

```toml
[mcp_servers.carta.env]
CARTA_ALLOW_WRITE = "1"
```

- `CARTA_ALLOW_WRITE`: set to `"1"` to let CARTA save images, regions, layouts and settings.
- `CARTA_WORKSPACE`: folder that holds the clones, for the builds and the function lists, if it is not
  the parent folder.
- `CARTA_FRONTEND`: frontend build that `carta_start` uses when you do not name one, such as
  `dev-current`. It takes the same names as `frontend` in [Testing branches](#testing-branches). Ask
  for the `installed` frontend to use the one of CARTA.app.
- `CARTA_EXECUTABLE`: full path of the `carta` command. Without it, the server uses
  `/Applications/CARTA.app`, then a `carta` from Homebrew or in `/usr/local/bin`.
- `CARTA_CHROME`: full path of the Chrome for pop-out windows. Without it, the server looks for Google
  Chrome, Chromium, Microsoft Edge and Brave.
- `CARTA_ARGS`: more CARTA options, as a JSON list, such as `["--port", "3010"]`. Without a
  port, the server uses the first free one from 3002.
- `CARTA_AUTH_TOKEN`: needed for `carta_connect`. Start CARTA with the same variable and
  `--enable_scripting`.

## Safety

`carta_start` starts CARTA in read-only mode, listening only on this computer. A snippet can still
list folders, read images and send requests to the internet, so read the code before allowing
`carta_run`, and do not let the app always allow it. Results and pictures go to the company that runs
the AI, which matters for unpublished data. `carta_connect` uses CARTA as it was started, so add `--read_only_mode` and
`--host 127.0.0.1` yourself. The draft in the snippet editor and the saved `_previous` snippet are
kept.

## Test

`npm run check` checks the types. `npm test` runs the unit tests, which need no CARTA and no clones.
`npm run test:live -- <folder> <image file>` drives a real CARTA in a headless browser from
`../carta_e2e_lite`, with a temporary home folder.
`npm run test:recipes -- <folder> <cube>` runs every recipe the same way.
`npm run test:popout -- <folder> <image file> [backend] [frontend] [widget]` tests the pop-out
windows in the installed Chrome, so windows appear for some seconds.

## License

GPL-3.0-or-later, the same as carta-frontend and carta-backend. See [COPYING.md](COPYING.md).
