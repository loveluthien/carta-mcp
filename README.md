# carta-mcp

A local MCP server that lets Claude Desktop's Chat tab control CARTA. Claude writes JavaScript
snippets, and the server runs them in the CARTA page through CARTA's scripting interface. It works
with a released CARTA (tested with 6.0.0).

The server follows the CARTA that is installed, so CARTA.app can upgrade at any time. `api/` holds
the functions that Claude can look up, one list for each CARTA version. For a new version, the server
makes the list from the `v<version>` tag in `../carta-frontend`. If the clone does not have the tag
yet, the server uses its newest list and says so. To get new tags:

```bash
git -C ../carta-frontend fetch --tags
```

## Install

Run `npm ci`, then add this to `mcpServers` in
`~/Library/Application Support/Claude/claude_desktop_config.json`, and restart Claude Desktop:

```json
"carta": {
  "command": "/absolute/path/to/node",
  "args": ["/absolute/path/to/carta-mcp/server.mjs"]
}
```

## Tools

| Tool | What it does |
|---|---|
| `carta_start` | Starts CARTA and opens it in the browser |
| `carta_stop` | Stops that CARTA |
| `carta_builds` | Lists the backend and frontend builds that can be tested |
| `carta_connect` | Uses a CARTA that is already open |
| `carta_run` | Runs a snippet, and gives back its return value or error |
| `carta_api` | Finds function names, without reading the frontend source |
| `carta_view` | Gives Claude a small picture of the image view |

CARTA stops when Claude Desktop quits, if `carta_start` started it. Reloading the page is fine.

## Testing branches

`carta_start` takes a `backend` and a `frontend`: a branch, the folder name of a worktree, a link
such as `dev-current`, or a part of a name that fits only one build. Without them it uses the
installed CARTA. You can combine any two, such as an installed backend with a frontend branch.

It finds the clones `../carta-backend` and `../carta-frontend`, and their git worktrees. It uses
builds that exist, and does not build anything. It says when a build is older than the last commit.
While CARTA runs, a file in the `.in-use/` folder of each chosen build tells others not to rebuild it.

## Settings

Optional, in `env` of the config entry:

- `CARTA_ALLOW_WRITE`: set to `"1"` to let CARTA save images, regions, layouts and settings.
- `CARTA_WORKSPACE`: folder that holds the clones, if it is not the parent folder.
- `CARTA_EXECUTABLE`: full path of the `carta` command. Without it, the server uses
  `/Applications/CARTA.app`, then a `carta` from Homebrew or in `/usr/local/bin`.
- `CARTA_ARGS`: more CARTA options, as a JSON list, such as `["--port", "3010"]`.
- `CARTA_AUTH_TOKEN`: needed for `carta_connect`. Start CARTA with the same variable and
  `--enable_scripting`.

## Safety

`carta_start` starts CARTA in read-only mode, listening only on this computer. A snippet can still
list folders, read images and send requests to the internet, so read the code before allowing
`carta_run`. `carta_connect` uses CARTA as it was started, so add `--read_only_mode` and
`--host 127.0.0.1` yourself. The draft in the snippet editor and the saved `_previous` snippet are
kept.

## Test

`npm test` runs the unit tests. `npm run test:live -- <folder> <image file>` drives a real CARTA in
a headless browser from `../carta_e2e_lite`, with a temporary home folder.

## License

GPL-3.0-or-later, the same as carta-frontend and carta-backend. See [COPYING.md](COPYING.md).
