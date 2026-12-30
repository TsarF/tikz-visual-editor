import * as path from 'node:path';
import * as vscode from 'vscode';
import { parseTikzPicture, type DiagramDocument, type RfSweepConfig } from '@tikz-studio/tikz-core';
import {
  compileStandaloneTikzPreview,
  extractStylesToSharedFile,
  getSharedSimWorker,
  scanWorkspacePreambles,
} from '@tikz-studio/node-services';
import { buildEditorWebviewHtml } from './webviewHtml.js';

export class TikzCustomEditorProvider
  implements vscode.CustomTextEditorProvider
{
  public static readonly viewType = 'tikzStudio.canvasEditor';

  constructor(private readonly context: vscode.ExtensionContext) {}

  public async resolveCustomTextEditor(
    document: vscode.TextDocument,
    webviewPanel: vscode.WebviewPanel
  ): Promise<void> {
    const mediaRoot = vscode.Uri.joinPath(this.context.extensionUri, 'media');
    webviewPanel.webview.options = {
      enableScripts: true,
      localResourceRoots: [mediaRoot],
    };
    webviewPanel.webview.html = buildEditorWebviewHtml(
      webviewPanel.webview,
      this.context.extensionUri
    );

    let revision = 1;
    let lastAppliedFromUi = '';

    const pushDocumentToWebview = async () => {
      const currentText = document.getText();
      if (currentText.trim() === lastAppliedFromUi.trim()) return;

      const preamble = await scanWorkspacePreambles(
        document.uri.fsPath
      ).catch(() => undefined);

      webviewPanel.webview.postMessage({
        type: 'init_or_update',
        tikzCode:
          currentText.trim() ||
          '\\begin{tikzpicture}[>=Latex]\n\\end{tikzpicture}',
        revision: ++revision,
        filePath: document.uri.fsPath,
        figureTitle: path.basename(document.uri.fsPath),
        katexMacros: preamble?.katexMacros ?? {},
        preambleStyleNames: Object.keys(preamble?.tikzStyles ?? {}),
      });
    };

    const docSub = vscode.workspace.onDidChangeTextDocument((ev) => {
      if (ev.document.uri.toString() === document.uri.toString()) {
        void pushDocumentToWebview();
      }
    });

    const msgSub = webviewPanel.webview.onDidReceiveMessage(async (msg) => {
      if (!msg || typeof msg.type !== 'string') return;

      if (msg.type === 'ui_ready') {
        await pushDocumentToWebview();
        return;
      }

      if (msg.type === 'code_changed') {
        const nextTikz = String(msg.tikzCode ?? '') + '\n';
        if (nextTikz.trim() === document.getText().trim()) return;
        lastAppliedFromUi = nextTikz;

        const edit = new vscode.WorkspaceEdit();
        const fullRange = new vscode.Range(
          document.positionAt(0),
          document.positionAt(document.getText().length)
        );
        edit.replace(document.uri, fullRange, nextTikz);
        await vscode.workspace.applyEdit(edit);
        return;
      }

      await handleCommonHostActions(
        msg,
        document.uri.fsPath,
        webviewPanel.webview
      );
    });

    webviewPanel.onDidDispose(() => {
      docSub.dispose();
      msgSub.dispose();
    });
  }
}

export async function handleCommonHostActions(
  msg: Record<string, unknown>,
  sourceFilePath: string,
  webview: vscode.Webview
): Promise<void> {
  if (msg.type === 'copy_to_clipboard') {
    await vscode.env.clipboard.writeText(String(msg.text ?? ''));
    return;
  }

  if (msg.type === 'request_tex_preview') {
    const tikzCode = String(msg.tikzCode ?? '');
    const preamble = await scanWorkspacePreambles(sourceFilePath).catch(
      () => undefined
    );
    const res = await compileStandaloneTikzPreview(tikzCode, { preamble });
    webview.postMessage({
      type: 'tex_preview_result',
      ok: res.ok,
      svg: res.svg,
      error: res.error,
      log: res.log,
    });
    return;
  }

  if (msg.type === 'extract_shared_preamble') {
    const tikzCode = String(msg.tikzCode ?? '');
    const diag = parseTikzPicture(tikzCode);
    const defaultUri = vscode.Uri.file(
      path.join(path.dirname(sourceFilePath), 'tikz-styles.tex')
    );
    const target = await vscode.window.showSaveDialog({
      defaultUri,
      filters: { 'LaTeX Styles': ['tex', 'sty'] },
      title: 'Save Shared TikZ Styles Preamble',
    });
    if (!target) return;
    await extractStylesToSharedFile(diag, target.fsPath);
    webview.postMessage({
      type: 'toast',
      message: `Saved shared \\tikzset styles to ${path.basename(target.fsPath)}.`,
    });
    return;
  }

  if (msg.type === 'save_explainer_markdown') {
    const markdown = String(msg.markdown ?? '');
    const base = path.basename(sourceFilePath, path.extname(sourceFilePath));
    const defaultUri = vscode.Uri.file(
      path.join(path.dirname(sourceFilePath), `${base}-system-explainer.md`)
    );
    const target = await vscode.window.showSaveDialog({
      defaultUri,
      filters: { Markdown: ['md'] },
      title: 'Export LLM System Explainer Brief',
    });
    if (!target) return;
    await vscode.workspace.fs.writeFile(
      target,
      Buffer.from(markdown, 'utf8')
    );
    webview.postMessage({
      type: 'toast',
      message: `Exported System Explainer to ${path.basename(target.fsPath)}.`,
    });
    return;
  }

  if (msg.type === 'sim_status_request') {
    try {
      const worker = getSharedSimWorker({
        onStatusChange: (status) => webview.postMessage({ type: 'sim_status', status }),
      });
      const status = await worker.ping();
      webview.postMessage({ type: 'sim_status', status });
    } catch (err) {
      webview.postMessage({
        type: 'sim_status',
        status: {
          state: 'error',
          error: err instanceof Error ? err.message : String(err),
        },
      });
    }
    return;
  }

  if (msg.type === 'sim_list_parts') {
    try {
      const worker = getSharedSimWorker();
      const res = await worker.listParts({ refresh: Boolean(msg.refresh) });
      webview.postMessage({
        type: 'sim_parts_list',
        parts: res.parts,
        partsDir: res.partsDir,
      });
    } catch (err) {
      webview.postMessage({
        type: 'toast',
        kind: 'error',
        message: `Parts library error: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
    return;
  }

  if (msg.type === 'sim_validate') {
    try {
      const worker = getSharedSimWorker();
      const result = await worker.validate(
        msg.diagram as DiagramDocument,
        path.dirname(sourceFilePath)
      );
      webview.postMessage({ type: 'sim_validation_result', result });
    } catch (err) {
      webview.postMessage({
        type: 'toast',
        kind: 'error',
        message: `Validation error: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
    return;
  }

  if (msg.type === 'sim_run') {
    try {
      const worker = getSharedSimWorker();
      const result = await worker.run(msg.diagram as DiagramDocument, {
        diagramDir: path.dirname(sourceFilePath),
        sweepOverride: msg.sweepOverride as RfSweepConfig | undefined,
      });
      webview.postMessage({ type: 'sim_run_result', result });
    } catch (err) {
      webview.postMessage({
        type: 'sim_run_result',
        result: {
          ok: false,
          domain: 'rf',
          error: err instanceof Error ? err.message : String(err),
          validation: { valid: false, domain: 'rf', diagnostics: [] },
        },
      });
    }
    return;
  }

  if (msg.type === 'sim_browse_file') {
    const target = String(msg.target ?? 'touchstone');
    const filters: Record<string, string[]> =
      target === 'touchstone'
        ? { 'Touchstone S-Parameters': ['s1p', 's2p', 's3p', 's4p'] }
        : target === 'phase_noise_csv'
          ? { 'Phase Noise CSV': ['csv', 'txt'] }
          : { 'Python Block': ['py'] };
    const picked = await vscode.window.showOpenDialog({
      canSelectMany: false,
      filters,
    });
    if (picked && picked[0]) {
      const rel = path
        .relative(path.dirname(sourceFilePath), picked[0].fsPath)
        .replace(/\\/g, '/');
      webview.postMessage({
        type: 'sim_file_picked',
        target,
        nodeId: typeof msg.nodeId === 'string' ? msg.nodeId : undefined,
        edgeId: typeof msg.edgeId === 'string' ? msg.edgeId : undefined,
        relativePath: rel || path.basename(picked[0].fsPath),
      });
    }
  }
}
