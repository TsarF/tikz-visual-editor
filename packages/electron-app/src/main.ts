import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {
  BrowserWindow,
  Menu,
  app,
  clipboard,
  dialog,
  ipcMain,
} from 'electron';
import chokidar, { type FSWatcher } from 'chokidar';
import { parseTikzPicture, type DiagramDocument, type RfSweepConfig } from '@tikz-studio/tikz-core';
import {
  type WorkspaceDiagramEntry,
  compileStandaloneTikzPreview,
  discoverWorkspaceDiagrams,
  disposeSharedSimWorker,
  extractStylesToSharedFile,
  getSharedSimWorker,
  indexTikzFiguresInTex,
  insertNewTikzFigureInTex,
  replaceTikzFigureInTex,
  scanWorkspacePreambles,
} from '@tikz-studio/node-services';

const STARTER_TIKZ = `\\begin{tikzpicture}[
  >=Latex,
  block/.style={draw, rectangle, thick, minimum height=1.0cm, minimum width=1.5cm, align=center},
  sum/.style={draw, circle, thick, minimum size=0.65cm, inner sep=0pt},
  branch/.style={fill, circle, inner sep=0pt, minimum size=3.8pt}
]
  \\node (r) at (0, 0) {$r(t)$};
  \\node[sum, label={[font=\\scriptsize, inner sep=1pt]155:$+$}, label={[font=\\scriptsize, inner sep=1pt]-115:$-$}] (sum1) at (1.5, 0) {};
  \\node[block, fill=blue!10] (C) at (3.5, 0) {$C(s)$};
  \\node[block, fill=green!10] (P) at (6.0, 0) {$P(s)$};
  \\node[branch] (tap1) at (7.5, 0) {};
  \\node (y) at (8.75, 0) {$y(t)$};

  \\draw[->, thick] (r.east) -- (sum1.west);
  \\draw[->, thick] (sum1.east) -- (C.west);
  \\draw[->, thick] (C.east) -- (P.west);
  \\draw[thick] (P.east) -- (tap1);
  \\draw[->, thick] (tap1) -- (y.west);
  \\draw[->, thick] (tap1) -- (7.5, -1.25) -| (sum1.south);
\\end{tikzpicture}\n`;

let mainWindow: BrowserWindow | null = null;
let rootTarget: string | undefined;
let entries: WorkspaceDiagramEntry[] = [];
let activeFilePath: string | undefined;
let activeFigureIndex = 0;
let revision = 1;
let lastSavedTikz = '';
let fileWatcher: FSWatcher | null = null;

function sendToUi(msg: Record<string, unknown>): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('tikz:host-msg', msg);
  }
}

async function refreshWorkspaceIndex(): Promise<void> {
  if (!rootTarget) return;
  try {
    entries = await discoverWorkspaceDiagrams(rootTarget);
  } catch {
    entries = [];
  }
  sendToUi({
    type: 'electron_workspace_state',
    rootPath: rootTarget,
    activeFilePath,
    activeFigureIndex,
    entries,
  });
}

async function selectDiagramEntry(
  filePath: string,
  figureIndex = 0
): Promise<void> {
  activeFilePath = filePath;
  activeFigureIndex = figureIndex;

  if (fileWatcher) {
    await fileWatcher.close();
    fileWatcher = null;
  }

  fileWatcher = chokidar.watch(filePath, {
    ignoreInitial: true,
    awaitWriteFinish: { stabilityThreshold: 120, pollInterval: 40 },
  });
  fileWatcher.on('change', () => {
    void loadActiveEntryIntoUi(true);
    void refreshWorkspaceIndex();
  });

  await refreshWorkspaceIndex();
  await loadActiveEntryIntoUi(false);
}

async function loadActiveEntryIntoUi(fromWatcher: boolean): Promise<void> {
  if (!activeFilePath) return;
  try {
    const content = await fs.readFile(activeFilePath, 'utf8');
    const ext = path.extname(activeFilePath).toLowerCase();
    let tikzCode = content;
    let figureTitle = path.basename(activeFilePath);

    if (ext === '.tex') {
      const figs = indexTikzFiguresInTex(content);
      const fig = figs[activeFigureIndex] ?? figs[0];
      if (!fig) return;
      activeFigureIndex = fig.index;
      tikzCode = fig.tikzCode;
      figureTitle = `${path.basename(activeFilePath)} · ${fig.displayTitle}`;
    }

    if (fromWatcher && tikzCode.trim() === lastSavedTikz.trim()) {
      return;
    }

    const preamble = await scanWorkspacePreambles(activeFilePath).catch(
      () => undefined
    );

    sendToUi({
      type: 'init_or_update',
      tikzCode,
      revision: ++revision,
      filePath: activeFilePath,
      figureTitle,
      katexMacros: preamble?.katexMacros ?? {},
      preambleStyleNames: Object.keys(preamble?.tikzStyles ?? {}),
    });
  } catch (err: unknown) {
    sendToUi({
      type: 'toast',
      kind: 'error',
      message:
        err instanceof Error ? err.message : 'Failed to load diagram file.',
    });
  }
}

async function persistActiveTikzChange(newTikz: string): Promise<void> {
  if (!activeFilePath) return;
  lastSavedTikz = newTikz;
  const ext = path.extname(activeFilePath).toLowerCase();

  if (ext === '.tex') {
    const currentTex = await fs.readFile(activeFilePath, 'utf8');
    const patched = replaceTikzFigureInTex(
      currentTex,
      activeFigureIndex,
      newTikz
    );
    await fs.writeFile(activeFilePath, patched, 'utf8');
  } else {
    await fs.writeFile(activeFilePath, newTikz.trim() + '\n', 'utf8');
  }
}

async function createWindow(): Promise<void> {
  // Remove Discordant Win32 white File/Edit/View/Window/Help menu ribbon
  Menu.setApplicationMenu(null);

  mainWindow = new BrowserWindow({
    width: 1480,
    height: 920,
    title: 'Visual TikZ Studio — Figure Workbench',
    backgroundColor: '#18181b',
    autoHideMenuBar: true,
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: '#18181b',
      symbolColor: '#e4e4e7',
      height: 40,
    },
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  const uiHtmlPath = path.resolve(
    __dirname,
    '../../editor-ui/dist/index.html'
  );
  await mainWindow.loadFile(uiHtmlPath);
}

ipcMain.on('tikz:ui-msg', async (_ev, msg: Record<string, unknown>) => {
  if (!msg || typeof msg.type !== 'string') return;

  switch (msg.type) {
    case 'ui_ready': {
      // Auto-open CLI target or monorepo examples directory if present
      const cliArg = process.argv.slice(2).find((a) => !a.startsWith('-'));
      const defaultExamples = path.resolve(__dirname, '../../../examples');
      const candidate = cliArg
        ? path.resolve(cliArg)
        : await fs
            .stat(defaultExamples)
            .then(() => defaultExamples)
            .catch(() => undefined);

      if (candidate) {
        rootTarget = candidate;
        await refreshWorkspaceIndex();
        if (entries.length > 0) {
          await selectDiagramEntry(
            entries[0].filePath,
            entries[0].figureIndex ?? 0
          );
        }
      }
      break;
    }

    case 'code_changed': {
      await persistActiveTikzChange(String(msg.tikzCode ?? '')).catch((err) => {
        sendToUi({
          type: 'toast',
          kind: 'error',
          message: `Save error: ${err instanceof Error ? err.message : String(err)}`,
        });
      });
      break;
    }

    case 'copy_to_clipboard': {
      clipboard.writeText(String(msg.text ?? ''));
      break;
    }

    case 'request_tex_preview': {
      const tikzCode = String(msg.tikzCode ?? '');
      const preamble = activeFilePath
        ? await scanWorkspacePreambles(activeFilePath).catch(() => undefined)
        : undefined;
      const res = await compileStandaloneTikzPreview(tikzCode, { preamble });
      sendToUi({
        type: 'tex_preview_result',
        ok: res.ok,
        svg: res.svg,
        error: res.error,
        log: res.log,
      });
      break;
    }

    case 'extract_shared_preamble': {
      if (!mainWindow) break;
      const diag = parseTikzPicture(String(msg.tikzCode ?? ''));
      const defaultPath = activeFilePath
        ? path.join(path.dirname(activeFilePath), 'tikz-styles.tex')
        : 'tikz-styles.tex';
      const saveRes = await dialog.showSaveDialog(mainWindow, {
        defaultPath,
        filters: [{ name: 'LaTeX Styles', extensions: ['tex', 'sty'] }],
      });
      if (!saveRes.canceled && saveRes.filePath) {
        await extractStylesToSharedFile(diag, saveRes.filePath);
        sendToUi({
          type: 'toast',
          message: `Extracted shared \\tikzset styles to ${path.basename(saveRes.filePath)}.`,
        });
      }
      break;
    }

    case 'save_explainer_markdown': {
      if (!mainWindow) break;
      const base = activeFilePath
        ? path.basename(activeFilePath, path.extname(activeFilePath))
        : 'diagram';
      const defaultPath = activeFilePath
        ? path.join(
            path.dirname(activeFilePath),
            `${base}-system-explainer.md`
          )
        : `${base}-system-explainer.md`;
      const saveRes = await dialog.showSaveDialog(mainWindow, {
        defaultPath,
        filters: [{ name: 'Markdown', extensions: ['md'] }],
      });
      if (!saveRes.canceled && saveRes.filePath) {
        await fs.writeFile(saveRes.filePath, String(msg.markdown ?? ''), 'utf8');
        sendToUi({
          type: 'toast',
          message: `Saved System Explainer to ${path.basename(saveRes.filePath)}.`,
        });
      }
      break;
    }

    case 'electron_open_file': {
      if (!mainWindow) break;
      const res = await dialog.showOpenDialog(mainWindow, {
        properties: ['openFile'],
        filters: [
          { name: 'TikZ & LaTeX Documents', extensions: ['tikz', 'tex'] },
        ],
      });
      if (!res.canceled && res.filePaths[0]) {
        rootTarget = res.filePaths[0];
        await refreshWorkspaceIndex();
        if (entries.length > 0) {
          await selectDiagramEntry(
            entries[0].filePath,
            entries[0].figureIndex ?? 0
          );
        } else if (rootTarget.toLowerCase().endsWith('.tex')) {
          activeFilePath = rootTarget;
          sendToUi({
            type: 'electron_workspace_state',
            rootPath: rootTarget,
            activeFilePath,
            activeFigureIndex: 0,
            entries: [],
          });
          sendToUi({
            type: 'toast',
            message:
              'No tikzpicture blocks found yet—click "+ New Figure in Active .tex" to add one.',
          });
        }
      }
      break;
    }

    case 'electron_open_folder': {
      if (!mainWindow) break;
      const res = await dialog.showOpenDialog(mainWindow, {
        properties: ['openDirectory'],
      });
      if (!res.canceled && res.filePaths[0]) {
        rootTarget = res.filePaths[0];
        await refreshWorkspaceIndex();
        if (entries.length > 0) {
          await selectDiagramEntry(
            entries[0].filePath,
            entries[0].figureIndex ?? 0
          );
        }
      }
      break;
    }

    case 'electron_new_tikz_file': {
      if (!mainWindow) break;
      const res = await dialog.showSaveDialog(mainWindow, {
        defaultPath: 'block-diagram.tikz',
        filters: [{ name: 'TikZ Diagram', extensions: ['tikz'] }],
      });
      if (!res.canceled && res.filePath) {
        await fs.writeFile(res.filePath, STARTER_TIKZ, 'utf8');
        if (!rootTarget) rootTarget = path.dirname(res.filePath);
        await selectDiagramEntry(res.filePath, 0);
      }
      break;
    }

    case 'electron_select_entry': {
      await selectDiagramEntry(
        String(msg.filePath),
        typeof msg.figureIndex === 'number' ? msg.figureIndex : 0
      );
      break;
    }

    case 'electron_insert_figure_in_tex': {
      const targetTex = String(msg.filePath);
      const texContent = await fs.readFile(targetTex, 'utf8');
      const inserted = insertNewTikzFigureInTex(
        texContent,
        STARTER_TIKZ,
        String(msg.caption ?? 'System Block Diagram')
      );
      await fs.writeFile(targetTex, inserted.updatedTex, 'utf8');
      await selectDiagramEntry(targetTex, inserted.figureIndex);
      sendToUi({
        type: 'toast',
        message: `Inserted Figure #${inserted.figureIndex + 1} into ${path.basename(targetTex)}.`,
      });
      break;
    }

    case 'sim_status_request': {
      try {
        const worker = getSharedSimWorker({
          onStatusChange: (status) => sendToUi({ type: 'sim_status', status }),
        });
        const status = await worker.ping();
        sendToUi({ type: 'sim_status', status });
      } catch (err) {
        sendToUi({
          type: 'sim_status',
          status: {
            state: 'error',
            error: err instanceof Error ? err.message : String(err),
          },
        });
      }
      break;
    }

    case 'sim_list_parts': {
      try {
        const worker = getSharedSimWorker({
          onStatusChange: (status) => sendToUi({ type: 'sim_status', status }),
        });
        const res = await worker.listParts({ refresh: Boolean(msg.refresh) });
        sendToUi({ type: 'sim_parts_list', parts: res.parts, partsDir: res.partsDir });
      } catch (err) {
        sendToUi({
          type: 'toast',
          kind: 'error',
          message: `Parts library error: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
      break;
    }

    case 'sim_validate': {
      try {
        const worker = getSharedSimWorker({
          onStatusChange: (status) => sendToUi({ type: 'sim_status', status }),
        });
        const result = await worker.validate(
          msg.diagram as DiagramDocument,
          activeFilePath ? path.dirname(activeFilePath) : undefined
        );
        sendToUi({ type: 'sim_validation_result', result });
      } catch (err) {
        sendToUi({
          type: 'toast',
          kind: 'error',
          message: `Validation error: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
      break;
    }

    case 'sim_run': {
      try {
        const worker = getSharedSimWorker({
          onStatusChange: (status) => sendToUi({ type: 'sim_status', status }),
        });
        const result = await worker.run(msg.diagram as DiagramDocument, {
          diagramDir: activeFilePath ? path.dirname(activeFilePath) : undefined,
          sweepOverride: msg.sweepOverride as RfSweepConfig | undefined,
        });
        sendToUi({ type: 'sim_run_result', result });
      } catch (err) {
        sendToUi({
          type: 'sim_run_result',
          result: {
            ok: false,
            domain: 'rf',
            error: err instanceof Error ? err.message : String(err),
            validation: { valid: false, domain: 'rf', diagnostics: [] },
          },
        });
      }
      break;
    }

    case 'sim_browse_file': {
      if (!mainWindow) break;
      const target = String(msg.target ?? 'touchstone');
      const filters =
        target === 'touchstone'
          ? [{ name: 'Touchstone S-Parameters', extensions: ['s1p', 's2p', 's3p', 's4p'] }]
          : target === 'phase_noise_csv'
            ? [{ name: 'CSV Phase Noise Mask', extensions: ['csv', 'txt'] }]
            : [{ name: 'Python Block Module', extensions: ['py'] }];
      const res = await dialog.showOpenDialog(mainWindow, {
        properties: ['openFile'],
        filters,
      });
      if (!res.canceled && res.filePaths[0]) {
        const picked = res.filePaths[0];
        const baseDir = activeFilePath ? path.dirname(activeFilePath) : path.dirname(picked);
        const rel = path.relative(baseDir, picked).replace(/\\/g, '/');
        sendToUi({
          type: 'sim_file_picked',
          target,
          nodeId: typeof msg.nodeId === 'string' ? msg.nodeId : undefined,
          edgeId: typeof msg.edgeId === 'string' ? msg.edgeId : undefined,
          relativePath: rel || path.basename(picked),
        });
      }
      break;
    }
  }
});

app.whenReady().then(createWindow);

app.on('window-all-closed', () => {
  if (fileWatcher) void fileWatcher.close();
  disposeSharedSimWorker();
  if (process.platform !== 'darwin') app.quit();
});
