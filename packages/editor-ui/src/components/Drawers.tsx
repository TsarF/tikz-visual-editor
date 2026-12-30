import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  type DiagramDocument,
  buildLlmCoDesignPrompt,
  exportSystemExplainerMarkdown,
  getRequiredPreambleSnippet,
} from '@tikz-studio/tikz-core';
import {
  Check,
  Copy,
  Download,
  Maximize2,
  RefreshCw,
  Sparkles,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { getHostBridge } from '../bridge/hostBridge.js';
import { DEFAULT_PANEL_LAYOUT, useEditorStore } from '../store/editorStore.js';
import { PanelSplitter } from './PanelSplitter.js';
import { SimDrawer } from './SimDrawer.js';

function parseSvgLengthPx(raw: string | null): number | null {
  if (!raw) return null;
  const m = /^\s*([+-]?\d+(?:\.\d+)?)\s*(px|pt|mm|cm|in)?\s*$/i.exec(raw);
  if (!m) return null;
  const val = Number(m[1]);
  if (!Number.isFinite(val) || val <= 0) return null;
  const unit = (m[2] ?? 'px').toLowerCase();
  if (unit === 'pt') return val * (96 / 72);
  if (unit === 'mm') return val * (96 / 25.4);
  if (unit === 'cm') return val * (96 / 2.54);
  if (unit === 'in') return val * 96;
  return val;
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function findHighlightedTikzLines(
  code: string,
  diagram: DiagramDocument,
  selectedNodeIds: string[],
  selectedEdgeId: string | null,
  selectedBraceId: string | null
): Set<number> {
  const result = new Set<number>();
  if (
    selectedNodeIds.length === 0 &&
    !selectedEdgeId &&
    !selectedBraceId
  ) {
    return result;
  }

  const lines = code.split('\n');
  const markPrecedingDoc = (lineIdx: number, entityId: string) => {
    if (lineIdx <= 0) return;
    const prev = lines[lineIdx - 1].trim();
    if (prev.startsWith(`% @doc ${entityId}:`)) {
      result.add(lineIdx - 1);
    }
  };

  if (selectedNodeIds.length > 0) {
    for (const id of selectedNodeIds) {
      const re = new RegExp(
        `\\\\(?:node|coordinate)\\b.*\\(${escapeRegex(id)}\\)(?=\\s|$|at|\\{|;)`
      );
      for (let i = 0; i < lines.length; i++) {
        if (re.test(lines[i])) {
          result.add(i);
          markPrecedingDoc(i, id);
          break;
        }
      }
    }
  }

  if (selectedEdgeId) {
    const edgeIdx = diagram.edges.findIndex((e) => e.id === selectedEdgeId);
    if (edgeIdx !== -1) {
      let seen = 0;
      for (let i = 0; i < lines.length; i++) {
        const trimmed = lines[i].trim();
        if (trimmed.startsWith('\\draw') && !trimmed.includes('decoration={brace')) {
          if (seen === edgeIdx) {
            result.add(i);
            markPrecedingDoc(i, selectedEdgeId);
            break;
          }
          seen++;
        }
      }
    }
  }

  if (selectedBraceId) {
    const braceIdx = diagram.braces.findIndex((b) => b.id === selectedBraceId);
    if (braceIdx !== -1) {
      let seen = 0;
      for (let i = 0; i < lines.length; i++) {
        const trimmed = lines[i].trim();
        if (trimmed.startsWith('\\draw') && trimmed.includes('decoration={brace')) {
          if (seen === braceIdx) {
            result.add(i);
            break;
          }
          seen++;
        }
      }
    }
  }

  return result;
}

export const BottomDrawers: React.FC = () => {
  const {
    activeDrawer,
    setActiveDrawer,
    rawTikz,
    diagram,
    selectedNodeIds,
    selectedEdgeId,
    selectedBraceId,
    applyCodeDrawerTikz,
    importFromDsl,
    previewLoading,
    previewSvg,
    previewError,
    requestTexPreview,
    setToast,
    drawerHeight,
    llmSplitRatio,
    setPanelSize,
  } = useEditorStore();

  const [codeDraft, setCodeDraft] = useState(rawTikz);
  const [dslInput, setDslInput] = useState('');
  const [dslError, setDslError] = useState<string | null>(null);

  const codeTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const codeBackdropRef = useRef<HTMLDivElement | null>(null);
  const llmSplitRef = useRef<HTMLDivElement | null>(null);
  const previewStageRef = useRef<HTMLDivElement | null>(null);
  const svgCardRef = useRef<HTMLDivElement | null>(null);

  const [previewZoom, setPreviewZoom] = useState(1);
  const [previewNaturalSize, setPreviewNaturalSize] = useState<{
    w: number;
    h: number;
  } | null>(null);
  const [previewPanning, setPreviewPanning] = useState(false);
  const previewPanRef = useRef<{
    startX: number;
    startY: number;
    origScrollLeft: number;
    origScrollTop: number;
  } | null>(null);

  useEffect(() => {
    setCodeDraft(rawTikz);
  }, [rawTikz]);

  // Measure compiled SVG natural size and auto-fit cleanly on new compilation
  useLayoutEffect(() => {
    if (activeDrawer !== 'preview' || !previewSvg || previewLoading) {
      return;
    }
    const card = svgCardRef.current;
    const stage = previewStageRef.current;
    const svgEl = card?.querySelector('svg');
    if (!svgEl) {
      setPreviewNaturalSize(null);
      return;
    }

    let natW = parseSvgLengthPx(svgEl.getAttribute('width'));
    let natH = parseSvgLengthPx(svgEl.getAttribute('height'));
    if (!natW || !natH) {
      const vb = svgEl.viewBox?.baseVal;
      if (vb && vb.width > 0 && vb.height > 0) {
        natW = vb.width * (96 / 72);
        natH = vb.height * (96 / 72);
      } else {
        const rect = svgEl.getBoundingClientRect();
        natW = rect.width || 300;
        natH = rect.height || 150;
      }
    }

    const natural = { w: natW, h: natH };
    setPreviewNaturalSize(natural);

    if (stage) {
      const availW = Math.max(80, stage.clientWidth - 68);
      const availH = Math.max(60, stage.clientHeight - 60);
      const fit = Math.min(1, availW / natural.w, availH / natural.h);
      const clampedFit = Math.max(0.35, Math.min(1, Number(fit.toFixed(2))));
      setPreviewZoom(clampedFit);
      stage.scrollTop = 0;
      stage.scrollLeft = 0;
    } else {
      setPreviewZoom(1);
    }
  }, [activeDrawer, previewSvg, previewLoading]);

  // Apply explicit zoom pixel sizing directly onto the rendered SVG
  useLayoutEffect(() => {
    if (activeDrawer !== 'preview' || !previewNaturalSize) return;
    const svgEl = svgCardRef.current?.querySelector('svg');
    if (!svgEl) return;
    svgEl.style.display = 'block';
    svgEl.style.width = `${(previewNaturalSize.w * previewZoom).toFixed(1)}px`;
    svgEl.style.height = `${(previewNaturalSize.h * previewZoom).toFixed(1)}px`;
    svgEl.style.maxWidth = 'none';
    svgEl.style.maxHeight = 'none';
  }, [activeDrawer, previewNaturalSize, previewZoom, previewSvg]);

  // Window-level drag panning for the preview stage
  useEffect(() => {
    if (!previewPanning) return;
    const prevUserSelect = document.body.style.userSelect;
    document.body.style.userSelect = 'none';

    const finish = () => {
      previewPanRef.current = null;
      setPreviewPanning(false);
    };
    const onMove = (e: MouseEvent) => {
      if (e.buttons === 0) {
        finish();
        return;
      }
      const st = previewPanRef.current;
      const stage = previewStageRef.current;
      if (!st || !stage) return;
      stage.scrollLeft = st.origScrollLeft - (e.clientX - st.startX);
      stage.scrollTop = st.origScrollTop - (e.clientY - st.startY);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', finish);
    window.addEventListener('blur', finish);
    return () => {
      document.body.style.userSelect = prevUserSelect;
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', finish);
      window.removeEventListener('blur', finish);
    };
  }, [previewPanning]);

  // Non-passive native wheel listener so zooming never scrolls the preview container
  useEffect(() => {
    if (activeDrawer !== 'preview') return;
    const stage = previewStageRef.current;
    if (!stage) return;

    const onWheel = (e: WheelEvent) => {
      if (!previewSvg) return;
      e.preventDefault();
      e.stopPropagation();
      const factor = e.deltaY < 0 ? 1.14 : 0.875;
      setPreviewZoom((z) =>
        Math.max(0.2, Math.min(5, Number((z * factor).toFixed(3))))
      );
    };

    stage.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      stage.removeEventListener('wheel', onWheel);
    };
  }, [activeDrawer, previewSvg]);

  const highlightedLines = useMemo(
    () =>
      findHighlightedTikzLines(
        codeDraft,
        diagram,
        selectedNodeIds,
        selectedEdgeId,
        selectedBraceId
      ),
    [codeDraft, diagram, selectedNodeIds, selectedEdgeId, selectedBraceId]
  );

  const highlightedLineNumbers = useMemo(
    () => Array.from(highlightedLines).sort((a, b) => a - b),
    [highlightedLines]
  );

  // Scroll TikZ code drawer smoothly to center the first highlighted line when selection changes
  useEffect(() => {
    if (activeDrawer !== 'code' || highlightedLineNumbers.length === 0) return;
    const ta = codeTextareaRef.current;
    if (!ta) return;
    const lineHeightPx = 18;
    const targetLine = highlightedLineNumbers[0];
    const targetTop = Math.max(0, targetLine * lineHeightPx - ta.clientHeight / 2 + lineHeightPx);
    ta.scrollTop = targetTop;
    if (codeBackdropRef.current) {
      codeBackdropRef.current.scrollTop = targetTop;
    }
  }, [activeDrawer, selectedNodeIds, selectedEdgeId, selectedBraceId, highlightedLineNumbers]);

  const systemExplainerMd = useMemo(
    () => exportSystemExplainerMarkdown(diagram),
    [diagram]
  );

  if (activeDrawer === 'none') return null;

  const bridge = getHostBridge();

  const copyText = (text: string, label: string) => {
    bridge.send({ type: 'copy_to_clipboard', text, label });
    navigator.clipboard?.writeText(text).catch(() => {});
    setToast({ text: `Copied ${label} to clipboard.`, kind: 'info' });
  };

  const clampDrawerHeight = (h: number) =>
    Math.max(140, Math.min(Math.max(220, window.innerHeight - 130), h));

  const fitPreviewToView = () => {
    const stage = previewStageRef.current;
    if (!stage || !previewNaturalSize) return;
    const availW = Math.max(80, stage.clientWidth - 68);
    const availH = Math.max(60, stage.clientHeight - 60);
    const fit = Math.min(5, Math.max(0.2, Math.min(availW / previewNaturalSize.w, availH / previewNaturalSize.h)));
    setPreviewZoom(Number(fit.toFixed(2)));
    stage.scrollTop = 0;
    stage.scrollLeft = 0;
  };

  return (
    <section
      className="bottom-drawer"
      style={{ height: clampDrawerHeight(drawerHeight) }}
    >
      <PanelSplitter
        orientation="horizontal"
        title="Drag to resize bottom drawer (double-click to reset)"
        onDragStart={() => clampDrawerHeight(drawerHeight)}
        onDragDelta={(startVal, dy) =>
          setPanelSize('drawer', clampDrawerHeight(startVal - dy))
        }
        onDoubleClick={() =>
          setPanelSize('drawer', DEFAULT_PANEL_LAYOUT.drawerHeight)
        }
      />

      <div className="drawer-header">
        <div className="drawer-tabs">
          <button
            className={`drawer-tab ${activeDrawer === 'code' ? 'active' : ''}`}
            onClick={() => setActiveDrawer('code')}
          >
            Two-Way TikZ Code
          </button>
          <button
            className={`drawer-tab ${activeDrawer === 'llm' ? 'active' : ''}`}
            onClick={() => setActiveDrawer('llm')}
          >
            LLM System Explainer & Topological DSL
          </button>
          <button
            className={`drawer-tab ${activeDrawer === 'preview' ? 'active' : ''}`}
            onClick={() => {
              setActiveDrawer('preview');
              if (!previewSvg && !previewLoading) requestTexPreview();
            }}
          >
            Compiled TeX Preview (pdflatex)
          </button>
          <button
            className={`drawer-tab ${activeDrawer === 'simulate' ? 'active' : ''}`}
            onClick={() => setActiveDrawer('simulate')}
          >
            RF Simulation
          </button>
        </div>

        <button
          className="icon-btn"
          title="Close Drawer"
          onClick={() => setActiveDrawer('none')}
        >
          <X size={15} />
        </button>
      </div>

      {activeDrawer === 'simulate' && <SimDrawer />}

      {activeDrawer === 'code' && (
        <div className="drawer-body code-drawer-body">
          <div className="drawer-toolbar">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span className="hint-text">
                Edit raw TikZ directly and click <strong>Sync to Canvas</strong>, or
                copy into your paper.
              </span>
              {highlightedLineNumbers.length > 0 && (
                <span className="selection-line-pill mono">
                  Selected:{' '}
                  {highlightedLineNumbers.length === 1
                    ? `Line ${highlightedLineNumbers[0] + 1}`
                    : `Lines ${highlightedLineNumbers.map((i) => i + 1).join(', ')}`}
                </span>
              )}
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              <button
                className="btn-secondary"
                onClick={() =>
                  copyText(
                    getRequiredPreambleSnippet(),
                    '\\usetikzlibrary preamble'
                  )
                }
              >
                <Copy size={13} /> Copy \usetikzlibrary
              </button>
              <button
                className="btn-secondary"
                onClick={() =>
                  bridge.send({
                    type: 'extract_shared_preamble',
                    tikzCode: rawTikz,
                  })
                }
              >
                Extract Shared \tikzset
              </button>
              <button
                className="btn-secondary"
                onClick={() => copyText(codeDraft, 'TikZ code')}
              >
                <Copy size={13} /> Copy TikZ
              </button>
              <button
                className="btn-primary"
                disabled={codeDraft === rawTikz}
                onClick={() => applyCodeDrawerTikz(codeDraft)}
              >
                <Check size={13} /> Sync to Canvas
              </button>
            </div>
          </div>
          <div className="code-editor-wrap">
            <div
              ref={codeBackdropRef}
              className="code-highlight-backdrop mono"
              aria-hidden="true"
            >
              {codeDraft.split('\n').map((lineText, idx) => (
                <div
                  key={idx}
                  className={`code-hl-line${highlightedLines.has(idx) ? ' highlighted' : ''}`}
                >
                  <span className="code-line-num">{idx + 1}</span>
                  <span className="code-hl-text">{lineText || ' '}</span>
                </div>
              ))}
            </div>
            <textarea
              ref={codeTextareaRef}
              className="code-editor-textarea mono"
              value={codeDraft}
              wrap="off"
              onChange={(e) => setCodeDraft(e.target.value)}
              onScroll={(e) => {
                if (codeBackdropRef.current) {
                  codeBackdropRef.current.scrollTop = e.currentTarget.scrollTop;
                  codeBackdropRef.current.scrollLeft = e.currentTarget.scrollLeft;
                }
              }}
              spellCheck={false}
            />
          </div>
        </div>
      )}

      {activeDrawer === 'llm' && (
        <div className="drawer-body llm-split-body" ref={llmSplitRef}>
          {/* Left pane: Diagram -> LLM System Explainer */}
          <div
            className="llm-pane"
            style={{ flex: `0 0 ${llmSplitRatio * 100}%` }}
          >
            <div className="drawer-toolbar">
              <strong>1. System Explainer (Diagram → LLM Project Planner)</strong>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <button
                  className="btn-secondary"
                  title="Copies a system prompt + current DSL so any chat LLM can design or extend your block diagram"
                  onClick={() =>
                    copyText(
                      buildLlmCoDesignPrompt(diagram),
                      'LLM Co-Design Prompt'
                    )
                  }
                >
                  <Sparkles size={13} /> Copy Co-Design Prompt
                </button>
                <button
                  className="btn-secondary"
                  onClick={() =>
                    bridge.send({
                      type: 'save_explainer_markdown',
                      markdown: systemExplainerMd,
                    })
                  }
                >
                  <Download size={13} /> Save .md
                </button>
                <button
                  className="btn-primary"
                  onClick={() =>
                    copyText(systemExplainerMd, 'System Explainer Markdown')
                  }
                >
                  <Copy size={13} /> Copy System Explainer
                </button>
              </div>
            </div>
            <textarea
              readOnly
              className="code-editor-textarea mono"
              value={systemExplainerMd}
            />
          </div>

          <PanelSplitter
            orientation="vertical"
            title="Drag to resize split panes (double-click to reset)"
            onDragStart={() => llmSplitRatio}
            onDragDelta={(startRatio, dx) => {
              const totalW = llmSplitRef.current?.clientWidth ?? 800;
              setPanelSize('llmSplit', startRatio + dx / Math.max(200, totalW));
            }}
            onDoubleClick={() =>
              setPanelSize('llmSplit', DEFAULT_PANEL_LAYOUT.llmSplitRatio)
            }
          />

          {/* Right pane: LLM -> Diagram Coordinate-Free Topological DSL */}
          <div className="llm-pane" style={{ flex: 1 }}>
            <div className="drawer-toolbar">
              <strong>2. Intuitive Block Design (LLM YAML/Markdown → Canvas)</strong>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <button
                  className="btn-secondary"
                  onClick={() => setDslInput(systemExplainerMd)}
                >
                  Load Current DSL
                </button>
                <button
                  className="btn-primary"
                  disabled={!dslInput.trim()}
                  onClick={async () => {
                    try {
                      setDslError(null);
                      await importFromDsl(dslInput);
                    } catch (err: unknown) {
                      setDslError(
                        err instanceof Error
                          ? err.message
                          : 'Failed to parse Topological DSL'
                      );
                    }
                  }}
                >
                  <Sparkles size={13} /> Import & Auto-Layout (0.25cm)
                </button>
              </div>
            </div>
            {dslError && <div className="error-banner">{dslError}</div>}
            <textarea
              className="code-editor-textarea mono"
              placeholder="Paste an LLM's YAML Topological Block DSL (or full Markdown reply containing a ```yaml block). ELKjs will auto-route and snap every block onto the 0.25cm TikZ grid..."
              value={dslInput}
              onChange={(e) => setDslInput(e.target.value)}
              spellCheck={false}
            />
          </div>
        </div>
      )}

      {activeDrawer === 'preview' && (
        <div className="drawer-body preview-drawer-body">
          <div className="drawer-toolbar">
            <span className="hint-text">
              Compiled via local <code>pdflatex</code> + <code>dvisvgm --no-fonts</code>{' '}
              — scroll to zoom, drag to pan.
            </span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              <button
                className="btn-secondary"
                title="Zoom Out"
                onClick={() =>
                  setPreviewZoom((z) => Math.max(0.2, Number((z * 0.85).toFixed(2))))
                }
              >
                <ZoomOut size={13} />
              </button>
              <button
                className="btn-secondary"
                title="Reset to 100%"
                onClick={() => setPreviewZoom(1)}
              >
                {Math.round(previewZoom * 100)}%
              </button>
              <button
                className="btn-secondary"
                title="Zoom In"
                onClick={() =>
                  setPreviewZoom((z) => Math.min(5, Number((z * 1.18).toFixed(2))))
                }
              >
                <ZoomIn size={13} />
              </button>
              <button
                className="btn-secondary"
                title="Fit to Preview Pane"
                disabled={!previewNaturalSize}
                onClick={fitPreviewToView}
              >
                <Maximize2 size={13} /> Fit
              </button>
              <button
                className="btn-primary"
                disabled={previewLoading}
                onClick={requestTexPreview}
              >
                <RefreshCw size={13} />{' '}
                {previewLoading ? 'Compiling...' : 'Recompile TeX'}
              </button>
            </div>
          </div>

          <div
            ref={previewStageRef}
            className="preview-stage"
            style={{ cursor: previewPanning ? 'grabbing' : previewSvg ? 'grab' : 'default' }}
            onMouseDown={(e) => {
              if (e.button !== 0 || !previewSvg) return;
              const stage = previewStageRef.current;
              if (!stage) return;
              previewPanRef.current = {
                startX: e.clientX,
                startY: e.clientY,
                origScrollLeft: stage.scrollLeft,
                origScrollTop: stage.scrollTop,
              };
              setPreviewPanning(true);
            }}
          >
            {previewLoading && (
              <div className="hint-text" style={{ margin: 'auto' }}>
                Running standalone pdflatex + dvisvgm...
              </div>
            )}
            {!previewLoading && previewError && (
              <pre
                className="error-banner mono"
                style={{ maxWidth: 680, margin: 'auto' }}
              >
                {previewError}
              </pre>
            )}
            {!previewLoading && previewSvg && (
              <div
                ref={svgCardRef}
                className="compiled-svg-card"
                dangerouslySetInnerHTML={{ __html: previewSvg }}
              />
            )}
          </div>
        </div>
      )}
    </section>
  );
};
