import React from 'react';
import {
  FileCode2,
  FilePlus2,
  FileText,
  FolderOpen,
  PanelLeftClose,
  PlusCircle,
} from 'lucide-react';
import { getHostBridge } from '../bridge/hostBridge.js';
import { useEditorStore } from '../store/editorStore.js';

export const ElectronFigureRail: React.FC = () => {
  const bridge = getHostBridge();
  const {
    electronRootPath,
    electronActiveFile,
    electronActiveFigureIndex,
    electronEntries,
    showWorkbenchRail,
    workbenchRailWidth,
    toggleWorkbenchRail,
  } = useEditorStore();

  if (bridge.env !== 'electron' || !showWorkbenchRail) return null;

  const activeIsTex = Boolean(
    electronActiveFile && electronActiveFile.toLowerCase().endsWith('.tex')
  );

  return (
    <aside className="electron-rail" style={{ width: workbenchRailWidth }}>
      <div className="electron-rail-header">
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: 6,
          }}
        >
          <div className="section-title" style={{ margin: 0 }}>
            Workbench Files & Figures
          </div>
          <button
            className="icon-btn"
            style={{ width: 20, height: 20 }}
            title="Hide Workbench Panel (Ctrl+B)"
            onClick={toggleWorkbenchRail}
          >
            <PanelLeftClose size={13} />
          </button>
        </div>
        <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
          <button
            className="btn-secondary"
            onClick={() => bridge.send({ type: 'electron_open_file' })}
            title="Open a .tikz or .tex file"
          >
            <FileCode2 size={13} /> Open File
          </button>
          <button
            className="btn-secondary"
            onClick={() => bridge.send({ type: 'electron_open_folder' })}
            title="Open a LaTeX project folder and index all figures"
          >
            <FolderOpen size={13} /> Folder
          </button>
          <button
            className="btn-secondary"
            onClick={() => bridge.send({ type: 'electron_new_tikz_file' })}
            title="Create a new standalone .tikz file"
          >
            <FilePlus2 size={13} /> New .tikz
          </button>
        </div>

        {activeIsTex && electronActiveFile && (
          <button
            className="btn-primary"
            style={{ width: '100%', marginTop: 7, justifyContent: 'center' }}
            onClick={() =>
              bridge.send({
                type: 'electron_insert_figure_in_tex',
                filePath: electronActiveFile,
                caption: 'System Block Diagram',
              })
            }
          >
            <PlusCircle size={13} /> + New Figure in Active .tex
          </button>
        )}
      </div>

      {electronRootPath && (
        <div className="electron-root-path" title={electronRootPath}>
          {electronRootPath}
        </div>
      )}

      <div className="electron-entry-list">
        {electronEntries.length === 0 ? (
          <div className="hint-text" style={{ padding: 12 }}>
            Open a <code>.tikz</code> file, a <code>.tex</code> paper, or a project
            folder to visually edit any <code>\begin&#123;tikzpicture&#125;</code>{' '}
            figure in place.
          </div>
        ) : (
          electronEntries.map((entry) => {
            const isActive =
              entry.filePath === electronActiveFile &&
              (entry.figureIndex ?? 0) === (electronActiveFigureIndex ?? 0);
            return (
              <button
                key={`${entry.filePath}::${entry.figureIndex ?? 'full'}`}
                className={`electron-entry-item ${isActive ? 'active' : ''}`}
                onClick={() =>
                  bridge.send({
                    type: 'electron_select_entry',
                    filePath: entry.filePath,
                    figureIndex: entry.figureIndex,
                  })
                }
                title={entry.filePath}
              >
                <FileText size={13} style={{ flexShrink: 0 }} />
                <div className="electron-entry-text">
                  <div className="electron-entry-title">
                    {entry.displayTitle}
                  </div>
                  {entry.startLine !== undefined && (
                    <div className="electron-entry-sub">
                      Lines {entry.startLine}–{entry.endLine}
                    </div>
                  )}
                </div>
              </button>
            );
          })
        )}
      </div>
    </aside>
  );
};
