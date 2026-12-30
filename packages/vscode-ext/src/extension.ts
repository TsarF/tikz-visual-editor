import * as path from 'node:path';
import * as vscode from 'vscode';
import {
  exportSystemExplainerMarkdown,
  getRequiredPreambleSnippet,
  parseTikzPicture,
} from '@tikz-studio/tikz-core';
import {
  disposeSharedSimWorker,
  extractStylesToSharedFile,
  indexTikzFiguresInTex,
  insertNewTikzFigureInTex,
} from '@tikz-studio/node-services';
import { TikzCustomEditorProvider } from './customEditor.js';
import {
  TikzCodeLensProvider,
  openInlineTikzSession,
} from './inlineTex.js';

const STARTER_TIKZ = `\\begin{tikzpicture}[
  >=Latex,
  block/.style={draw, rectangle, thick, minimum height=1.0cm, minimum width=1.5cm, align=center},
  sum/.style={draw, circle, thick, minimum size=0.65cm, inner sep=0pt},
  branch/.style={fill, circle, inner sep=0pt, minimum size=3.8pt}
]
  \\node (r) at (0, 0) {$r(t)$};
  \\node[sum, label={[font=\\scriptsize, inner sep=1pt]155:$+$}, label={[font=\\scriptsize, inner sep=1pt]-115:$-$}] (sum1) at (1.5, 0) {};
  \\node[block] (C) at (3.5, 0) {$C(s)$};
  \\node[block] (P) at (6.0, 0) {$P(s)$};
  \\node[branch] (tap1) at (7.5, 0) {};
  \\node (y) at (8.75, 0) {$y(t)$};

  \\draw[->, thick] (r.east) -- (sum1.west);
  \\draw[->, thick] (sum1.east) -- (C.west);
  \\draw[->, thick] (C.east) -- (P.west);
  \\draw[thick] (P.east) -- (tap1);
  \\draw[->, thick] (tap1) -- (y.west);
  \\draw[->, thick] (tap1) -- (7.5, -1.25) -| (sum1.south);
\\end{tikzpicture}`;

export function activate(context: vscode.ExtensionContext): void {
  const customProvider = new TikzCustomEditorProvider(context);
  const codeLensProvider = new TikzCodeLensProvider();

  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider(
      TikzCustomEditorProvider.viewType,
      customProvider,
      {
        webviewOptions: { retainContextWhenHidden: true },
      }
    ),
    vscode.languages.registerCodeLensProvider(
      [
        { language: 'latex' },
        { language: 'tex' },
        { scheme: 'file', pattern: '**/*.tex' },
      ],
      codeLensProvider
    )
  );

  context.subscriptions.push(
    vscode.commands.registerCommand(
      'tikzStudio.openInlineBlock',
      async (uri?: vscode.Uri, figIdx?: number) => {
        const activeEditor = vscode.window.activeTextEditor;
        const targetUri = uri ?? activeEditor?.document.uri;
        if (!targetUri) return;

        let index = figIdx ?? 0;
        if (figIdx === undefined && activeEditor) {
          const offset = activeEditor.document.offsetAt(
            activeEditor.selection.active
          );
          const figs = indexTikzFiguresInTex(activeEditor.document.getText());
          const containing = figs.find(
            (f) => offset >= f.startOffset && offset <= f.endOffset
          );
          if (containing) index = containing.index;
        }
        await openInlineTikzSession(context, targetUri, index);
      }
    ),

    vscode.commands.registerCommand(
      'tikzStudio.insertDiagramInTex',
      async () => {
        const editor = vscode.window.activeTextEditor;
        if (!editor) return;
        const doc = editor.document;
        const inserted = insertNewTikzFigureInTex(
          doc.getText(),
          STARTER_TIKZ,
          'Closed-Loop Block Diagram'
        );
        const edit = new vscode.WorkspaceEdit();
        edit.replace(
          doc.uri,
          new vscode.Range(
            doc.positionAt(0),
            doc.positionAt(doc.getText().length)
          ),
          inserted.updatedTex
        );
        await vscode.workspace.applyEdit(edit);
        codeLensProvider.refresh();
        await openInlineTikzSession(context, doc.uri, inserted.figureIndex);
      }
    ),

    vscode.commands.registerCommand(
      'tikzStudio.copyRequiredLibraries',
      async () => {
        await vscode.env.clipboard.writeText(getRequiredPreambleSnippet());
        void vscode.window.showInformationMessage(
          'Copied required \\usetikzlibrary{...} preamble lines to clipboard.'
        );
      }
    ),

    vscode.commands.registerCommand(
      'tikzStudio.extractSharedPreamble',
      async () => {
        const editor = vscode.window.activeTextEditor;
        if (!editor) return;
        const text = editor.document.getText();
        const diag = parseTikzPicture(text);
        const defaultUri = vscode.Uri.file(
          path.join(
            path.dirname(editor.document.uri.fsPath),
            'tikz-styles.tex'
          )
        );
        const target = await vscode.window.showSaveDialog({
          defaultUri,
          filters: { 'LaTeX Styles': ['tex', 'sty'] },
        });
        if (!target) return;
        await extractStylesToSharedFile(diag, target.fsPath);
        void vscode.window.showInformationMessage(
          `Extracted shared \\tikzset styles to ${path.basename(target.fsPath)}.`
        );
      }
    ),

    vscode.commands.registerCommand(
      'tikzStudio.exportSystemExplainer',
      async () => {
        const editor = vscode.window.activeTextEditor;
        if (!editor) return;
        const text = editor.document.getText();
        const figs = indexTikzFiguresInTex(text);
        const rawTikz = figs.length > 0 ? figs[0].tikzCode : text;
        const diag = parseTikzPicture(rawTikz);
        const md = exportSystemExplainerMarkdown(diag);
        const doc = await vscode.workspace.openTextDocument({
          content: md,
          language: 'markdown',
        });
        await vscode.window.showTextDocument(doc, vscode.ViewColumn.Beside);
      }
    )
  );
}

export function deactivate(): void {
  disposeSharedSimWorker();
}
