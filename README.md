# Visual TikZ Studio

Visual two-way **TikZ block-diagram & system-architecture editor** featuring:
1. **VS Code Extension** (`*.tikz` Custom Editor + `*.tex` inline `CodeLens` above `\begin{tikzpicture}`)
2. **Standalone Electron Desktop Workbench** (Figure-centric `.tikz` & `.tex` visual editor with live `chokidar` disk sync)
3. **Bidirectional LLM Co-Design & MCP Server**:
   - **Diagram → LLM System Explainer:** Attach non-visual `% @doc` planning metadata (roles, signal/interface contracts, target modules) in the Inspector and export a **Structured Markdown System Architecture Brief** for LLM project planning.
   - **LLM → Diagram Block Design:** Paste coordinate-free **Topological YAML/Markdown DSL** (or connect coding agents to the built-in **MCP Server**) to automatically lay out orthogonal block diagrams snapped onto the `0.25 cm` TikZ grid via **ELKjs**.

## Quickstart

```powershell
# Build all workspace packages
npm run build

# Run unit tests (two-way TikZ sync, ELKjs auto-layout, DSL round-trip, TeX compilation)
npm test

# Launch the Standalone Electron Desktop Workbench (auto-opens examples/)
npm run dev:electron
```

### Debugging the VS Code Extension
Open this repository (`tikz-visual-editor`) as your active workspace in VS Code and press **`F5`** (*Run Visual TikZ Studio VS Code Extension*).

### MCP Server & CLI

Configure in any MCP client:
```json
{
  "mcpServers": {
    "tikz-visual-studio": {
      "command": "node",
      "args": ["C:/Users/Nikita/Documents/Repos/tikz-visual-editor/packages/mcp-server/dist/index.js"]
    }
  }
}
```

Or run directly from the CLI:
```powershell
node packages/mcp-server/dist/index.js list examples
node packages/mcp-server/dist/index.js explain examples/velocity-control-loop.tikz
node packages/mcp-server/dist/index.js preview-check examples/velocity-control-loop.tikz
```
