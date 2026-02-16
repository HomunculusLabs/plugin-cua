# @elizaos/plugin-cua

Computer Use Agent (CUA) plugin for [ElizaOS](https://elizaos.ai). Control desktops through vision models — click, type, scroll, and automate any GUI.

## Features

- **Provider-agnostic** — works with any vision-capable model (Anthropic, OpenAI, Google, etc.) via ElizaOS's `IMAGE_DESCRIPTION` model type
- **Local VM support** — connect directly to a [Lume](https://github.com/trycua/lume) VM or any CUA computer-server via WebSocket
- **Cloud sandbox support** — connect to [CUA](https://cua.ai) cloud sandboxes
- **OpenAI computer-use** — optional direct integration with OpenAI's `computer-use-preview` tool
- **Safety checks** — pause-and-approve workflow for sensitive actions (OpenAI runner)
- **ElizaOS native** — registers as actions, services, providers, and routes

## Quick Start

### Local mode (recommended)

Connect to a local CUA computer-server (e.g. running inside a Lume VM):

```bash
# Set the host — no API key needed
export CUA_HOST=localhost:8002

# The plugin uses whatever model provider ElizaOS has configured
# (Anthropic, OpenAI, Google, etc.)
```

### Cloud mode

Connect to a CUA cloud sandbox:

```bash
export CUA_API_KEY=your-cua-api-key
export CUA_SANDBOX_NAME=your-sandbox-name
```

### OpenAI computer-use mode

Use OpenAI's native computer-use tool instead of the provider-agnostic runner:

```bash
export CUA_HOST=localhost:8002  # or CUA_API_KEY + CUA_SANDBOX_NAME
export CUA_COMPUTER_USE_MODEL=computer-use-preview
export OPENAI_API_KEY=sk-...
```

## Installation

```bash
# npm
npm install @elizaos/plugin-cua

# or install via ElizaOS plugin system
elizaos plugins install @elizaos/plugin-cua
```

## Architecture

```
ElizaOS Runtime
  └─ plugin-cua
       ├─ CuaComputerService        # Manages connection + runner lifecycle
       │    ├─ LocalComputer         # WebSocket to local CUA server
       │    └─ CloudComputer         # @trycua/computer SDK (cloud API)
       ├─ ElizaModelRunner           # Provider-agnostic (IMAGE_DESCRIPTION)
       │    └─ screenshot → model → parse JSON action → execute → loop
       ├─ OpenAIComputerUseRunner    # OpenAI Responses API (computer_use_preview)
       │    └─ screenshot → model → native tool call → execute → loop
       └─ Actions
            ├─ CUA_RUN_TASK          # "Open terminal and list files"
            ├─ CUA_SCREENSHOT        # Take a screenshot
            ├─ CUA_APPROVE           # Approve a paused safety check
            └─ CUA_CANCEL            # Cancel a running task
```

### Runner selection

| `CUA_COMPUTER_USE_MODEL` | `OPENAI_API_KEY` | Runner |
|---|---|---|
| `auto` (default) | any/none | **ElizaModelRunner** — uses whatever provider ElizaOS has |
| `computer-use-preview` | required | **OpenAIComputerUseRunner** — native OpenAI tool |

## Configuration

| Variable | Required | Default | Description |
|---|---|---|---|
| `CUA_HOST` | One of `CUA_HOST` or `CUA_API_KEY` | — | Local mode: `host:port` of CUA computer-server |
| `CUA_API_KEY` | One of `CUA_HOST` or `CUA_API_KEY` | — | Cloud mode: CUA API key |
| `CUA_SANDBOX_NAME` | Cloud mode only | — | Cloud sandbox name |
| `CUA_OS_TYPE` | No | `macos` | `linux`, `windows`, `macos`, `android` |
| `CUA_COMPUTER_USE_MODEL` | No | `auto` | `auto` or an OpenAI model name |
| `OPENAI_API_KEY` | Only with OpenAI model | — | OpenAI API key |
| `CUA_MAX_STEPS` | No | `30` | Max actions per task |
| `CUA_AUTO_ACK_SAFETY_CHECKS` | No | `false` | Auto-approve safety checks |
| `CUA_CONNECT_ON_START` | No | `false` | Connect on plugin init |
| `CUA_DISCONNECT_AFTER_RUN` | No | `true` | Disconnect after each task |

## API Routes

The plugin registers HTTP routes under the ElizaOS API server:

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/status` | Connection and run status |
| `POST` | `/api/run` | Start a computer-use task |
| `POST` | `/api/approve` | Approve a paused safety check |
| `POST` | `/api/cancel` | Cancel a running task |
| `GET` | `/api/screenshot` | Take a screenshot (returns base64 PNG) |

## Local Development

```bash
# Install dependencies
bun install

# Build
bun run build

# Format
bun run format
```

### Setting up a local VM

1. Install [Lume](https://github.com/trycua/lume): `brew install lume`
2. Pull a macOS image: `lume pull macos-sequoia-vanilla`
3. Start the VM: `lume run macos-sequoia-vanilla`
4. The CUA computer-server runs on `ws://localhost:8002/ws` inside the VM

## How it works

The **ElizaModelRunner** (default) implements a screenshot → reason → act loop:

1. **Screenshot** — captures the current screen via WebSocket
2. **Vision** — sends the screenshot + task prompt to the model via `runtime.useModel(IMAGE_DESCRIPTION, { imageUrl, prompt })`
3. **Parse** — extracts a JSON action from the model's response
4. **Execute** — sends the action (click, type, scroll, etc.) via WebSocket
5. **Loop** — repeats until the model returns `{ "type": "done" }` or max steps reached

The model returns one action per step as JSON:

```json
{"type": "click", "x": 500, "y": 300, "button": "left"}
{"type": "type", "text": "hello world"}
{"type": "keypress", "keys": ["command", "s"]}
{"type": "scroll", "x": 500, "y": 300, "scroll_x": 0, "scroll_y": -3}
{"type": "done", "message": "Task completed successfully"}
```

## License

MIT
