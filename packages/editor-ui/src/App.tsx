import React, { useEffect } from 'react';
import { getHostBridge } from './bridge/hostBridge.js';
import { TikzCanvas } from './canvas/TikzCanvas.js';
import { BottomDrawers } from './components/Drawers.js';
import { ElectronFigureRail } from './components/ElectronFigureRail.js';
import { Inspector } from './components/Inspector.js';
import { Palette } from './components/Palette.js';
import { PanelSplitter } from './components/PanelSplitter.js';
import { TopToolbar } from './components/TopToolbar.js';
import { DEFAULT_PANEL_LAYOUT, useEditorStore } from './store/editorStore.js';

export const App: React.FC = () => {
  const bridge = getHostBridge();
  const isElectron = bridge.env === 'electron';

  const {
    initFromHost,
    setElectronWorkspace,
    setTexPreviewResult,
    toastMessage,
    setToast,
    setSimWorkerStatus,
    setSimPartsLibrary,
    setSimValidation,
    setSimRunResult,
    applyPickedSimFile,
    showWorkbenchRail,
    showPalette,
    showInspector,
    workbenchRailWidth,
    paletteWidth,
    inspectorWidth,
    toggleWorkbenchRail,
    togglePalette,
    setPanelSize,
  } = useEditorStore();

  useEffect(() => {
    const unsub = bridge.subscribe((msg) => {
      switch (msg.type) {
        case 'init_or_update':
          initFromHost(msg);
          break;
        case 'tex_preview_result':
          setTexPreviewResult(msg);
          break;
        case 'electron_workspace_state':
          setElectronWorkspace(msg);
          break;
        case 'toast':
          setToast({ text: msg.message, kind: msg.kind ?? 'info' });
          break;
        case 'sim_status':
          setSimWorkerStatus(msg.status);
          break;
        case 'sim_parts_list':
          setSimPartsLibrary(msg.parts);
          break;
        case 'sim_validation_result':
          setSimValidation(msg.result);
          break;
        case 'sim_run_result':
          setSimRunResult(msg.result);
          break;
        case 'sim_file_picked':
          applyPickedSimFile(msg);
          break;
      }
    });

    bridge.send({ type: 'ui_ready' });
    return unsub;
  }, [
    bridge,
    initFromHost,
    setElectronWorkspace,
    setTexPreviewResult,
    setToast,
    setSimWorkerStatus,
    setSimPartsLibrary,
    setSimValidation,
    setSimRunResult,
    applyPickedSimFile,
  ]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        if (isElectron) toggleWorkbenchRail();
        else togglePalette();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isElectron, togglePalette, toggleWorkbenchRail]);

  useEffect(() => {
    if (!toastMessage) return;
    const t = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(t);
  }, [toastMessage, setToast]);

  return (
    <div className="app-shell">
      <TopToolbar />
      <div className="workbench-body">
        <ElectronFigureRail />
        {isElectron && showWorkbenchRail && (
          <PanelSplitter
            orientation="vertical"
            title="Drag to resize Workbench panel (double-click to reset)"
            onDragStart={() => workbenchRailWidth}
            onDragDelta={(startVal, dx) => setPanelSize('workbench', startVal + dx)}
            onDoubleClick={() =>
              setPanelSize('workbench', DEFAULT_PANEL_LAYOUT.workbenchRailWidth)
            }
          />
        )}
        <Palette />
        {showPalette && (
          <PanelSplitter
            orientation="vertical"
            title="Drag to resize Palette panel (double-click to reset)"
            onDragStart={() => paletteWidth}
            onDragDelta={(startVal, dx) => setPanelSize('palette', startVal + dx)}
            onDoubleClick={() =>
              setPanelSize('palette', DEFAULT_PANEL_LAYOUT.paletteWidth)
            }
          />
        )}
        <main className="center-stage">
          <TikzCanvas />
          <BottomDrawers />
        </main>
        {showInspector && (
          <PanelSplitter
            orientation="vertical"
            title="Drag to resize Inspector panel (double-click to reset)"
            onDragStart={() => inspectorWidth}
            onDragDelta={(startVal, dx) => setPanelSize('inspector', startVal - dx)}
            onDoubleClick={() =>
              setPanelSize('inspector', DEFAULT_PANEL_LAYOUT.inspectorWidth)
            }
          />
        )}
        <Inspector />
      </div>

      {toastMessage && (
        <div
          className={`toast-pill ${toastMessage.kind === 'error' ? 'error' : ''}`}
        >
          {toastMessage.text}
        </div>
      )}
    </div>
  );
};
