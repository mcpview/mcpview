# @mcpview/create

Canonical project scaffolder for **[@mcpview/server](https://github.com/mcpview/mcpview)** +
**[@mcpview/compose](https://github.com/mcpview/mcpview)** MCP servers and widgets.

Generates the unified `src/ui/widgets/` architecture with:

- Domain presets (`--preset=generic|engineering`, default `generic`):
  - `generic`: wires the domain-agnostic `@mcpview` semantic selection contract
    (`semantic.selection.changed` → `semantic.selection.apply`, `io.casys.semantic-selection/1.0`)
    for any domain (ERPNext, finance, dates/months, tables, etc.)
  - `engineering`: pre-fills `part`, `requirement`, and `artifact` compose ports
    (`part.selected/focus`, `requirement.selected/focus`, `artifact.selected/focus`) for
    CAD/CFD/FEA/SysML solver MCPs
- Zero-dependency `deno bundle` single-file HTML widgets (`build:ui` + `check:ui:bundle`)
- Light/dark host theming (`--theme=light|dark|auto`)
- Optional multi-locale i18n (`--locales=en,fr`) driven by `hostContext.locale` +
  `Intl.NumberFormat`
- Configurable `@mcpview/compose` `ui/compose/event` ports (`--compose-ports=<list|none>`),
  supporting `semantic`, engineering ports, arbitrary custom kebab-case/camelCase port names, or
  `none`
- Aligned with `@mcpview/server@^0.31.0` HTTP `Host` & `Origin` guard:
  - `--allowed-origins=<url1,url2>` (runtime `MCP_ALLOWED_ORIGINS` / legacy `MCP_CORS_ORIGINS`;
    supports `http(s)://host[:port]` and `http(s)://host:*`; wildcard `"*"` is rejected; omitting
    preserves loopback-only defaults on `127.0.0.1`)
  - `--allowed-hosts=<h1,h2>` (runtime `MCP_ALLOWED_HOSTS`; supports `host[:port]` and `[::1]`;
    wildcard `"*"` is rejected; omitting preserves loopback + bound-hostname defaults)
  - `--cors-origins=<url1,url2>` accepted as a deprecated alias for `--allowed-origins`
- Optional Level-2 Code Mode snippets (`--snippets` / `--no-snippets`)
- HTTP auth presets (`--auth=none|bearer|oidc`), concurrency (`--concurrency`), and rate limiting
  (`--rate-limit`)
- Optional hardened `Dockerfile` (`--docker`) and `@deno/dnt` npm build script (`--npm`)
- Interactive wizard when run without arguments in a TTY (prompts for preset first so defaults adapt
  automatically)

## Usage

### Interactive mode

```sh
deno run -A packages/create/cli.ts
```

### Scripted CLI mode

Generic app (default preset with semantic selection + HTTP Host/Origin guard defaults):

```sh
deno run -A packages/create/cli.ts erpnext \
  --scope=@casys \
  --port=3041 \
  --views=overview,ledger \
  --locales=en,fr \
  --allowed-origins=https://app.example.com,http://localhost:* \
  --allowed-hosts=mcp.lan \
  --out=./mcp-erpnext
```

Engineering solver preset (`part`, `requirement`, `artifact` compose ports):

```sh
deno run -A packages/create/cli.ts acoustics \
  --preset=engineering \
  --scope=@casys \
  --port=3041 \
  --views=verdict,spectrum \
  --locales=en,fr \
  --auth=bearer \
  --rate-limit \
  --docker \
  --out=./mcp-acoustics
```

Once published to JSR:

```sh
deno run -A jsr:@mcpview/create/cli erpnext --views=overview,ledger --locales=en,fr
```

## License

MIT
