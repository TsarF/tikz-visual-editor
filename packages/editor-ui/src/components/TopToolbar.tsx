import React, { useEffect, useRef, useState } from 'react';
import { exportSystemExplainerMarkdown } from '@tikz-studio/tikz-core';
import {
  Activity,
  Bot,
  Code2,
  Eye,
  FlipHorizontal2,
  FlipVertical2,
  LayoutGrid,
  LayoutList,
  Maximize2,
  Moon,
  PanelLeft,
  PanelRight,
  Play,
  Redo2,
  RotateCcw,
  RotateCw,
  Sun,
  Undo2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { getHostBridge } from '../bridge/hostBridge.js';
import { useEditorStore } from '../store/editorStore.js';

export const TopToolbar: React.FC = () => {
  const bridge = getHostBridge();
  const isElectron = bridge.env === 'electron';

  const {
    diagram,
    filePath,
    figureTitle,
    zoom,
    pan,
    canvasTheme,
    activeDrawer,
    showWorkbenchRail,
    showPalette,
    showInspector,
    toggleWorkbenchRail,
    togglePalette,
    toggleInspector,
    resetPanelLayout,
    undoStack,
    redoStack,
    selectedNodeIds,
    selectedEdgeId,
    clipboard,
    undo,
    redo,
    copySelection,
    pasteClipboard,
    duplicateSelection,
    selectAll,
    deleteSelected,
    rotateSelectedNodes,
    flipSelectedNodes,
    setZoomPan,
    setCanvasTheme,
    setActiveDrawer,
    runAutoLayout,
    requestTexPreview,
    simMode,
    simWorkerStatus,
    simRunning,
    setSimMode,
    requestSimRun,
  } = useEditorStore();

  const [openMenu, setOpenMenu] = useState<'file' | 'edit' | 'view' | null>(
    null
  );
  const menuContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!openMenu) return;
    const onDown = (e: MouseEvent) => {
      if (
        menuContainerRef.current &&
        !menuContainerRef.current.contains(e.target as Node)
      ) {
        setOpenMenu(null);
      }
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [openMenu]);

  const toggleDrawer = (tab: 'code' | 'llm' | 'preview' | 'simulate') => {
    if (activeDrawer === tab) {
      setActiveDrawer('none');
    } else if (tab === 'preview') {
      requestTexPreview();
    } else {
      setActiveDrawer(tab);
    }
  };

  const runMenuAction = (fn: () => void) => {
    fn();
    setOpenMenu(null);
  };

  return (
    <header
      className={`top-toolbar ${isElectron ? 'electron-titlebar' : ''}`}
    >
      <div className="toolbar-group no-drag" ref={menuContainerRef}>
        <span className="brand-badge">TikZ Studio</span>

        {isElectron && (
          <div className="app-menubar">
            <div className="menu-anchor">
              <button
                className={`menu-trigger ${openMenu === 'file' ? 'open' : ''}`}
                onClick={() =>
                  setOpenMenu(openMenu === 'file' ? null : 'file')
                }
              >
                File
              </button>
              {openMenu === 'file' && (
                <div className="dark-menu-dropdown">
                  <button
                    className="dark-menu-item"
                    onClick={() =>
                      runMenuAction(() =>
                        bridge.send({ type: 'electron_open_file' })
                      )
                    }
                  >
                    <span>Open .tikz / .tex File…</span>
                  </button>
                  <button
                    className="dark-menu-item"
                    onClick={() =>
                      runMenuAction(() =>
                        bridge.send({ type: 'electron_open_folder' })
                      )
                    }
                  >
                    <span>Open Project Folder…</span>
                  </button>
                  <button
                    className="dark-menu-item"
                    onClick={() =>
                      runMenuAction(() =>
                        bridge.send({ type: 'electron_new_tikz_file' })
                      )
                    }
                  >
                    <span>New Standalone .tikz File…</span>
                  </button>
                  <div className="dark-menu-sep" />
                  <button
                    className="dark-menu-item"
                    onClick={() =>
                      runMenuAction(() =>
                        bridge.send({
                          type: 'save_explainer_markdown',
                          markdown: exportSystemExplainerMarkdown(diagram),
                        })
                      )
                    }
                  >
                    <span>Export LLM System Explainer (.md)…</span>
                  </button>
                </div>
              )}
            </div>

            <div className="menu-anchor">
              <button
                className={`menu-trigger ${openMenu === 'edit' ? 'open' : ''}`}
                onClick={() =>
                  setOpenMenu(openMenu === 'edit' ? null : 'edit')
                }
              >
                Edit
              </button>
              {openMenu === 'edit' && (
                <div className="dark-menu-dropdown">
                  <button
                    className="dark-menu-item"
                    disabled={undoStack.length === 0}
                    onClick={() => runMenuAction(undo)}
                  >
                    <span>Undo</span>
                    <kbd>Ctrl+Z</kbd>
                  </button>
                  <button
                    className="dark-menu-item"
                    disabled={redoStack.length === 0}
                    onClick={() => runMenuAction(redo)}
                  >
                    <span>Redo</span>
                    <kbd>Ctrl+Y</kbd>
                  </button>
                  <div className="dark-menu-sep" />
                  <button
                    className="dark-menu-item"
                    disabled={selectedNodeIds.length === 0}
                    onClick={() => runMenuAction(copySelection)}
                  >
                    <span>Copy</span>
                    <kbd>Ctrl+C</kbd>
                  </button>
                  <button
                    className="dark-menu-item"
                    disabled={!clipboard}
                    onClick={() => runMenuAction(pasteClipboard)}
                  >
                    <span>Paste</span>
                    <kbd>Ctrl+V</kbd>
                  </button>
                  <button
                    className="dark-menu-item"
                    disabled={selectedNodeIds.length === 0}
                    onClick={() => runMenuAction(duplicateSelection)}
                  >
                    <span>Duplicate</span>
                    <kbd>Ctrl+D</kbd>
                  </button>
                  <button
                    className="dark-menu-item"
                    onClick={() => runMenuAction(selectAll)}
                  >
                    <span>Select All</span>
                    <kbd>Ctrl+A</kbd>
                  </button>
                  <button
                    className="dark-menu-item"
                    disabled={
                      selectedNodeIds.length === 0 && !selectedEdgeId
                    }
                    onClick={() => runMenuAction(deleteSelected)}
                  >
                    <span>Delete Selected</span>
                    <kbd>Del</kbd>
                  </button>
                  <div className="dark-menu-sep" />
                  <button
                    className="dark-menu-item"
                    disabled={selectedNodeIds.length === 0}
                    onClick={() => runMenuAction(() => rotateSelectedNodes(-90))}
                  >
                    <span>Rotate 90° CW</span>
                    <kbd>R</kbd>
                  </button>
                  <button
                    className="dark-menu-item"
                    disabled={selectedNodeIds.length === 0}
                    onClick={() => runMenuAction(() => rotateSelectedNodes(90))}
                  >
                    <span>Rotate 90° CCW</span>
                    <kbd>Shift+R</kbd>
                  </button>
                  <button
                    className="dark-menu-item"
                    disabled={selectedNodeIds.length === 0}
                    onClick={() => runMenuAction(() => flipSelectedNodes('x'))}
                  >
                    <span>Flip Horizontal</span>
                    <kbd>X</kbd>
                  </button>
                  <button
                    className="dark-menu-item"
                    disabled={selectedNodeIds.length === 0}
                    onClick={() => runMenuAction(() => flipSelectedNodes('y'))}
                  >
                    <span>Flip Vertical</span>
                    <kbd>Y</kbd>
                  </button>
                  <div className="dark-menu-sep" />
                  <button
                    className="dark-menu-item"
                    onClick={() => runMenuAction(() => void runAutoLayout())}
                  >
                    <span>Auto-Layout Orthogonal Grid</span>
                  </button>
                </div>
              )}
            </div>

            <div className="menu-anchor">
              <button
                className={`menu-trigger ${openMenu === 'view' ? 'open' : ''}`}
                onClick={() =>
                  setOpenMenu(openMenu === 'view' ? null : 'view')
                }
              >
                View
              </button>
              {openMenu === 'view' && (
                <div className="dark-menu-dropdown">
                  <button
                    className="dark-menu-item"
                    onClick={() =>
                      runMenuAction(() => setZoomPan(zoom * 1.18, pan))
                    }
                  >
                    <span>Zoom In</span>
                    <kbd>Wheel Up</kbd>
                  </button>
                  <button
                    className="dark-menu-item"
                    onClick={() =>
                      runMenuAction(() => setZoomPan(zoom * 0.85, pan))
                    }
                  >
                    <span>Zoom Out</span>
                    <kbd>Wheel Down</kbd>
                  </button>
                  <button
                    className="dark-menu-item"
                    onClick={() =>
                      runMenuAction(() => setZoomPan(1, { x: 180, y: 260 }))
                    }
                  >
                    <span>Reset Zoom (100%)</span>
                  </button>
                  <div className="dark-menu-sep" />
                  <button
                    className="dark-menu-item"
                    onClick={() =>
                      runMenuAction(() =>
                        setCanvasTheme(
                          canvasTheme === 'paper' ? 'dark' : 'paper'
                        )
                      )
                    }
                  >
                    <span>
                      Switch to {canvasTheme === 'paper' ? 'Dark' : 'Paper'}{' '}
                      Canvas
                    </span>
                  </button>
                  <div className="dark-menu-sep" />
                  <button
                    className="dark-menu-item"
                    onClick={() => runMenuAction(toggleWorkbenchRail)}
                  >
                    <span>
                      {showWorkbenchRail ? 'Hide' : 'Show'} Workbench Panel
                    </span>
                    <kbd>Ctrl+B</kbd>
                  </button>
                  <button
                    className="dark-menu-item"
                    onClick={() => runMenuAction(togglePalette)}
                  >
                    <span>{showPalette ? 'Hide' : 'Show'} Palette</span>
                  </button>
                  <button
                    className="dark-menu-item"
                    onClick={() => runMenuAction(toggleInspector)}
                  >
                    <span>{showInspector ? 'Hide' : 'Show'} Inspector</span>
                  </button>
                  <button
                    className="dark-menu-item"
                    onClick={() => runMenuAction(resetPanelLayout)}
                  >
                    <span>Reset Panel Layout</span>
                  </button>
                  <div className="dark-menu-sep" />
                  <button
                    className="dark-menu-item"
                    onClick={() => runMenuAction(() => toggleDrawer('code'))}
                  >
                    <span>Toggle Two-Way TikZ Code</span>
                  </button>
                  <button
                    className="dark-menu-item"
                    onClick={() => runMenuAction(() => toggleDrawer('llm'))}
                  >
                    <span>Toggle LLM Explainer & DSL</span>
                  </button>
                  <button
                    className="dark-menu-item"
                    onClick={() => runMenuAction(() => toggleDrawer('preview'))}
                  >
                    <span>Compile TeX Preview (pdflatex)</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        <span className="doc-crumb" title={filePath}>
          {figureTitle ?? diagram.title ?? 'Untitled Block Diagram'}
        </span>

        <div className="toolbar-divider" />

        {isElectron && (
          <button
            className={`tool-btn ${showWorkbenchRail ? 'active' : ''}`}
            onClick={toggleWorkbenchRail}
            title="Toggle Workbench Panel (Ctrl+B)"
          >
            <PanelLeft size={14} />
          </button>
        )}
        <button
          className={`tool-btn ${showPalette ? 'active' : ''}`}
          onClick={togglePalette}
          title="Toggle Block Palette"
        >
          <LayoutList size={14} />
        </button>
        <button
          className={`tool-btn ${showInspector ? 'active' : ''}`}
          onClick={toggleInspector}
          title="Toggle Inspector Panel"
        >
          <PanelRight size={14} />
        </button>
      </div>

      <div className="toolbar-group no-drag">
        <button
          className="tool-btn"
          disabled={undoStack.length === 0}
          onClick={undo}
          title="Undo (Ctrl+Z)"
        >
          <Undo2 size={14} />
        </button>
        <button
          className="tool-btn"
          disabled={redoStack.length === 0}
          onClick={redo}
          title="Redo (Ctrl+Y)"
        >
          <Redo2 size={14} />
        </button>

        <div className="toolbar-divider" />

        <button
          className="tool-btn"
          disabled={selectedNodeIds.length === 0}
          onClick={() => rotateSelectedNodes(90)}
          title="Rotate 90° CCW (Shift+R)"
        >
          <RotateCcw size={14} />
        </button>
        <button
          className="tool-btn"
          disabled={selectedNodeIds.length === 0}
          onClick={() => rotateSelectedNodes(-90)}
          title="Rotate 90° CW (R)"
        >
          <RotateCw size={14} />
        </button>
        <button
          className="tool-btn"
          disabled={selectedNodeIds.length === 0}
          onClick={() => flipSelectedNodes('x')}
          title="Flip Horizontal (X)"
        >
          <FlipHorizontal2 size={14} />
        </button>
        <button
          className="tool-btn"
          disabled={selectedNodeIds.length === 0}
          onClick={() => flipSelectedNodes('y')}
          title="Flip Vertical (Y)"
        >
          <FlipVertical2 size={14} />
        </button>

        <div className="toolbar-divider" />

        <button
          className="tool-btn"
          onClick={() => setZoomPan(zoom * 0.85, pan)}
          title="Zoom Out (Scroll Down)"
        >
          <ZoomOut size={14} />
        </button>
        <button
          className="tool-btn"
          onClick={() => setZoomPan(1, { x: 180, y: 260 })}
          title="Reset 100% View"
        >
          <Maximize2 size={13} />
          <span>{Math.round(zoom * 100)}%</span>
        </button>
        <button
          className="tool-btn"
          onClick={() => setZoomPan(zoom * 1.18, pan)}
          title="Zoom In (Scroll Up)"
        >
          <ZoomIn size={14} />
        </button>

        <div className="toolbar-divider" />

        <button
          className="tool-btn"
          onClick={() => void runAutoLayout()}
          title="Auto-layout blocks & feedback wires onto 0.25cm grid (ELKjs)"
        >
          <LayoutGrid size={14} />
          <span>Auto-Layout</span>
        </button>

        <button
          className="tool-btn"
          onClick={() =>
            setCanvasTheme(canvasTheme === 'paper' ? 'dark' : 'paper')
          }
          title="Toggle Paper-White / Dark Canvas Backdrop"
        >
          {canvasTheme === 'paper' ? <Moon size={14} /> : <Sun size={14} />}
        </button>
      </div>

      <div className="toolbar-group no-drag">
        <button
          className={`tool-btn ${simMode ? 'sim-active' : ''}`}
          onClick={() => setSimMode(!simMode)}
          title="Toggle RF Simulation Mode (port-role badges, probe clicks, stage metrics)"
        >
          <Activity size={14} />
          <span>Sim Mode</span>
        </button>
        {simMode && (
          <>
            <button
              className="tool-btn sim-run-btn"
              disabled={simRunning}
              onClick={() => requestSimRun()}
              title="Run RF Frequency-Domain + N-Port S-Parameter Simulation"
            >
              <Play size={13} />
              <span>{simRunning ? 'Running…' : 'Run'}</span>
            </button>
            <span
              className={`sim-worker-pill ${simWorkerStatus.state}`}
              title={simWorkerStatus.error ?? `Python Worker: ${simWorkerStatus.state}`}
            >
              <span className="sim-worker-dot" />
              {simWorkerStatus.state === 'ready'
                ? 'Py Ready'
                : simWorkerStatus.state === 'starting'
                  ? 'Warming'
                  : simWorkerStatus.state === 'error'
                    ? 'Py Err'
                    : 'Py Idle'}
            </span>
          </>
        )}
        <div className="toolbar-divider" />
        <button
          className={`tool-btn ${activeDrawer === 'simulate' ? 'active' : ''}`}
          onClick={() => toggleDrawer('simulate')}
        >
          <Activity size={14} />
          <span>Simulate</span>
        </button>
        <button
          className={`tool-btn ${activeDrawer === 'code' ? 'active' : ''}`}
          onClick={() => toggleDrawer('code')}
        >
          <Code2 size={14} />
          <span>TikZ Code</span>
        </button>
        <button
          className={`tool-btn accent ${activeDrawer === 'llm' ? 'active' : ''}`}
          onClick={() => toggleDrawer('llm')}
        >
          <Bot size={14} />
          <span>LLM Explainer & DSL</span>
        </button>
        <button
          className={`tool-btn ${activeDrawer === 'preview' ? 'active' : ''}`}
          onClick={() => toggleDrawer('preview')}
        >
          <Eye size={14} />
          <span>TeX Preview</span>
        </button>
      </div>
    </header>
  );
};
