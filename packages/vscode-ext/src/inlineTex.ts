import * as path from 'node:path';
import * as vscode from 'vscode';
import {
  indexTikzFiguresInTex,
  scanWorkspacePreambles,
} from '@tikz-studio/node-services';
import { handleCommonHostActions } from './customEditor.js';
import { buildEditorWebviewHtml } from './webviewHtml.js';

export class TikzCodeLensProvider implements vscode.CodeLensProvider {
  private readonly changeEmitter = new vscode.EventEmitter<void>();
  public readonly onDidChangeCodeLenses = this.changeEmitter.event;

  public refresh(): void {
    this.changeEmitter.fire();
  }

  public provideCodeLenses(document: vscode.TextDocument): vscode.CodeLens[] {
    const figures = indexTikzFiguresInTex(document.getText());
    return figures.map((fig) => {
      const pos = document.positionAt(fig.startOffset);
      const range = new vscode.Range(pos, pos);
      return new vscode.CodeLens(range, {
        title: `$(circuit-board) Edit Visually in TikZ Studio (${fig.displayTitle})`,
        command: 'tikzStudio.openInlineBlock',
        arguments: [document.uri, fig.index],
      });
    });
  }
}

export async function openInlineTikzSession(
  context: vscode.ExtensionContext,
  docUri: vscode.Uri,
  figureIndex: number
): Promise<void> {
  const document = await vscode.workspace.openTextDocument(docUri);
  const figs = indexTikzFiguresInTex(document.getText());
  const initialFig = figs[figureIndex];
  if (!initialFig) {
    void vscode.window.showWarningMessage(
      `Could not locate tikzpicture #${figureIndex + 1} in ${path.basename(docUri.fsPath)}.`
    );
    return;
  }

  const mediaRoot = vscode.Uri.joinPath(context.extensionUri, 'media');
  const panel = vscode.window.createWebviewPanel(
    'tikzStudio.inlineBlock',
    `TikZ: ${initialFig.displayTitle}`,
    vscode.ViewColumn.Beside,
    {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [mediaRoot],
    }
  );

  panel.webview.html = buildEditorWebviewHtml(
    panel.webview,
    context.extensionUri
  );

  let revision = 1;
  let lastAppliedTikz = '';

  const pushCurrentSpanToWebview = async () => {
    const currentFigs = indexTikzFiguresInTex(document.getText());
    const fig = currentFigs[figureIndex];
    if (!fig) return;
    if (fig.tikzCode.trim() === lastAppliedTikz.trim()) return;

    const preamble = await scanWorkspacePreambles(document.uri.fsPath).catch(
      () => undefined
    );

    panel.webview.postMessage({
      type: 'init_or_update',
      tikzCode: fig.tikzCode,
      revision: ++revision,
      filePath: document.uri.fsPath,
      figureTitle: `${path.basename(document.uri.fsPath)} · ${fig.displayTitle}`,
      katexMacros: preamble?.katexMacros ?? {},
      preambleStyleNames: Object.keys(preamble?.tikzStyles ?? {}),
    });
  };

  const docSub = vscode.workspace.onDidChangeTextDocument((ev) => {
    if (ev.document.uri.toString() === document.uri.toString()) {
      void pushCurrentSpanToWebview();
    }
  });

  const msgSub = panel.webview.onDidReceiveMessage(async (msg) => {
    if (!msg || typeof msg.type !== 'string') return;

    if (msg.type === 'ui_ready') {
      await pushCurrentSpanToWebview();
      return;
    }

    if (msg.type === 'code_changed') {
      const currentText = document.getText();
      const currentFigs = indexTikzFiguresInTex(currentText);
      const fig = currentFigs[figureIndex];
      if (!fig) return;

      const rawTikz = String(msg.tikzCode ?? '').trim();
      if (rawTikz === fig.tikzCode.trim()) return;
      lastAppliedTikz = rawTikz;

      // Preserve leading indentation on \begin{tikzpicture}
      const lineStartPos = document.lineAt(
        document.positionAt(fig.startOffset).line
      );
      const indentMatch = /^[ \t]*/.exec(lineStartPos.text);
      const indent = indentMatch ? indentMatch[0] : '';
      const eol = document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
      const formatted = rawTikz
        .split(/\r?\n/)
        .map((line, idx) =>
          idx === 0 || line.length === 0 ? line : `${indent}${line}`
        )
        .join(eol);

      const edit = new vscode.WorkspaceEdit();
      edit.replace(
        document.uri,
        new vscode.Range(
          document.positionAt(fig.startOffset),
          document.positionAt(fig.endOffset)
        ),
        formatted
      );
      await vscode.workspace.applyEdit(edit);
      return;
    }

    await handleCommonHostActions(msg, document.uri.fsPath, panel.webview);
  });

  panel.onDidDispose(() => {
    docSub.dispose();
    msgSub.dispose();
  });
}
