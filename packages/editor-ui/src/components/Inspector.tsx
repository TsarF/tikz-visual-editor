import React from 'react';
import {
  type ArrowTipStyle,
  type CardinalSide,
  type LatexFontSize,
  type LinePattern,
  type LineThickness,
  type PlanningDoc,
  type PortPolarity,
  type SumVariant,
  getNodeBoxCm,
  hasNodeTransform,
  isCircularNodeKind,
  isTriangleNodeKind,
  normalizeRotationDeg,
  TRIANGLE_ALTITUDE_TO_BASE,
  TRIANGLE_BASE_TO_ALTITUDE,
} from '@tikz-studio/tikz-core';
import {
  FlipHorizontal2,
  FlipVertical2,
  GitBranchPlus,
  Maximize,
  Plus,
  RotateCcw,
  RotateCw,
  Trash2,
} from 'lucide-react';
import { useEditorStore } from '../store/editorStore.js';
import {
  FILL_SWATCHES,
  STROKE_SWATCHES,
  resolveXcolorToCss,
} from '../utils/xcolor.js';
import { SimInspector } from './SimInspector.js';

const POLARITIES: Array<{ value: PortPolarity; label: string }> = [
  { value: '', label: '·' },
  { value: '+', label: '+' },
  { value: '-', label: '−' },
  { value: '\\pm', label: '±' },
];

interface PlanningDocEditorProps {
  heading: string;
  doc?: PlanningDoc;
  onChange: (next: PlanningDoc) => void;
}

const PlanningDocEditor: React.FC<PlanningDocEditorProps> = ({
  heading,
  doc,
  onChange,
}) => {
  const current = doc ?? {};
  return (
    <div className="panel-section">
      <div className="section-title">{heading}</div>
      <div className="hint-text">
        Saved as <code>% @doc</code> comments (invisible in LaTeX PDF) and exported
        in the LLM System Explainer.
      </div>
      <label className="field-label">Role / Responsibility</label>
      <input
        className="text-input"
        placeholder="e.g. 24GHz LNA front-end stage"
        value={current.role ?? ''}
        onChange={(e) => onChange({ ...current, role: e.target.value })}
      />
      <label className="field-label">Signal / Interface Contract</label>
      <input
        className="text-input mono"
        placeholder="e.g. 50Ω RF (-70dBm, 24.0-24.25GHz)"
        value={current.contract ?? ''}
        onChange={(e) => onChange({ ...current, contract: e.target.value })}
      />
      <label className="field-label">Target Module / Part</label>
      <input
        className="text-input mono"
        placeholder="e.g. hw/rf_frontend/lna_stage"
        value={current.module ?? ''}
        onChange={(e) => onChange({ ...current, module: e.target.value })}
      />
      <label className="field-label">Implementation Notes</label>
      <textarea
        className="text-area"
        rows={2}
        placeholder="NF < 2.5dB, Gain = 18dB, P1dB..."
        value={current.notes ?? ''}
        onChange={(e) => onChange({ ...current, notes: e.target.value })}
      />
    </div>
  );
};

export const Inspector: React.FC = () => {
  const {
    diagram,
    measuredLabels,
    selectedNodeIds,
    selectedEdgeId,
    selectedBraceId,
    updateNode,
    setNodeManualSize,
    resetNodeAutoscale,
    rotateSelectedNodes,
    setNodeRotation,
    flipSelectedNodes,
    resetNodeTransform,
    addPortOnSide,
    removePort,
    updateEdge,
    resetEdgeRoute,
    insertTapOnEdge,
    updateBrace,
    updateDiagramDoc,
    setGridStep,
    commitDiagram,
    deleteSelected,
    showInspector,
    inspectorWidth,
    inspectorTab,
    setInspectorTab,
  } = useEditorStore();

  if (!showInspector) return null;

  const tabSwitcher = (
    <div className="inspector-tab-bar">
      <button
        className={`inspector-tab-btn ${inspectorTab === 'design' ? 'active' : ''}`}
        onClick={() => setInspectorTab('design')}
      >
        Design
      </button>
      <button
        className={`inspector-tab-btn ${inspectorTab === 'simulate' ? 'active' : ''}`}
        onClick={() => setInspectorTab('simulate')}
      >
        Simulate
      </button>
    </div>
  );

  if (inspectorTab === 'simulate') {
    return (
      <aside className="side-panel right-inspector" style={{ width: inspectorWidth }}>
        {tabSwitcher}
        <SimInspector />
      </aside>
    );
  }

  const singleNode =
    selectedNodeIds.length === 1
      ? diagram.nodes.find((n) => n.id === selectedNodeIds[0])
      : undefined;
  const selectedEdge = selectedEdgeId
    ? diagram.edges.find((e) => e.id === selectedEdgeId)
    : undefined;
  const selectedBrace = selectedBraceId
    ? diagram.braces.find((b) => b.id === selectedBraceId)
    : undefined;

  if (singleNode) {
    const liveBox = getNodeBoxCm(singleNode, diagram.nodes, measuredLabels);
    const isManualSize =
      singleNode.sizeMode === 'manual' ||
      singleNode.style?.textWidthCm !== undefined;
    const circular = isCircularNodeKind(singleNode.kind);
    const triangular = isTriangleNodeKind(singleNode.kind);
    const isQuarterTurn =
      Math.abs((normalizeRotationDeg(singleNode.rotationDeg) % 180) - 90) < 1e-3;

    return (
      <aside className="side-panel right-inspector" style={{ width: inspectorWidth }}>
        {tabSwitcher}
        <div className="panel-section">
          <div className="inspector-header">
            <span className="section-title" style={{ margin: 0 }}>
              Node: <code>{singleNode.id}</code>
            </span>
            <button
              className="icon-btn danger"
              title="Delete Node (Del)"
              onClick={deleteSelected}
            >
              <Trash2 size={14} />
            </button>
          </div>

          {singleNode.kind !== 'tap' && singleNode.kind !== 'group_fit' && (
            <>
              <label className="field-label">Inner LaTeX Label</label>
              <input
                className="text-input mono"
                value={singleNode.label}
                onChange={(e) =>
                  updateNode(singleNode.id, (n) => ({
                    ...n,
                    label: e.target.value,
                  }))
                }
                placeholder="e.g. MCU (RP$2350$) or $G(s)$"
              />
            </>
          )}

          <label className="field-label">
            {singleNode.kind === 'group_fit'
              ? 'Subsystem Header Caption'
              : 'External Caption (optional)'}
          </label>
          <input
            className="text-input"
            value={singleNode.caption ?? ''}
            onChange={(e) =>
              updateNode(singleNode.id, (n) => ({
                ...n,
                caption: e.target.value || undefined,
              }))
            }
            placeholder="e.g. 24 GHz Front-End"
          />

          {singleNode.kind !== 'group_fit' && (
            <div className="row-2col" style={{ marginTop: 8 }}>
              <div>
                <label className="field-label">X (cm)</label>
                <input
                  type="number"
                  step={diagram.gridStepCm || 0.25}
                  className="text-input mono"
                  value={singleNode.position.x}
                  onChange={(e) =>
                    updateNode(singleNode.id, (n) => ({
                      ...n,
                      position: {
                        ...n.position,
                        x: Number(e.target.value) || 0,
                      },
                    }))
                  }
                />
              </div>
              <div>
                <label className="field-label">Y (cm)</label>
                <input
                  type="number"
                  step={diagram.gridStepCm || 0.25}
                  className="text-input mono"
                  value={singleNode.position.y}
                  onChange={(e) =>
                    updateNode(singleNode.id, (n) => ({
                      ...n,
                      position: {
                        ...n.position,
                        y: Number(e.target.value) || 0,
                      },
                    }))
                  }
                />
              </div>
            </div>
          )}
        </div>

        {/* Block Rescaling & Autoscale Section */}
        {singleNode.kind !== 'tap' &&
          singleNode.kind !== 'group_fit' &&
          singleNode.kind !== 'io' && (
            <div className="panel-section">
              <div className="inspector-header" style={{ marginBottom: 6 }}>
                <span className="section-title" style={{ margin: 0 }}>
                  Block Size & Wrapping
                </span>
                {isManualSize && (
                  <button
                    className="mini-pill"
                    title="Snap block back to natural single-line TikZ fit"
                    onClick={() => resetNodeAutoscale(singleNode.id)}
                  >
                    <Maximize size={11} style={{ marginRight: 3 }} />
                    Autoscale
                  </button>
                )}
              </div>

              <div className="mode-toggle-bar">
                <button
                  className={`mode-toggle-btn ${!isManualSize ? 'active' : ''}`}
                  onClick={() => resetNodeAutoscale(singleNode.id)}
                >
                  Autoscale to Text
                </button>
                <button
                  className={`mode-toggle-btn ${isManualSize ? 'active' : ''}`}
                  onClick={() =>
                    setNodeManualSize(
                      singleNode.id,
                      Number(liveBox.widthCm.toFixed(2)),
                      Number(liveBox.heightCm.toFixed(2))
                    )
                  }
                >
                  Manual (Wrap)
                </button>
              </div>

              <div className="row-2col" style={{ marginTop: 7 }}>
                <div>
                  <label className="field-label">
                    {circular ? 'Diameter (cm)' : 'Width (cm)'}
                  </label>
                  <input
                    type="number"
                    min={0.4}
                    step={diagram.gridStepCm || 0.25}
                    className="text-input mono"
                    value={Number(liveBox.widthCm.toFixed(2))}
                    onChange={(e) => {
                      const w = Math.max(0.4, Number(e.target.value) || 1);
                      if (triangular) {
                        const alt = isQuarterTurn
                          ? w * TRIANGLE_ALTITUDE_TO_BASE
                          : w;
                        setNodeManualSize(
                          singleNode.id,
                          alt,
                          alt * TRIANGLE_BASE_TO_ALTITUDE
                        );
                      } else {
                        setNodeManualSize(
                          singleNode.id,
                          w,
                          circular ? w : liveBox.heightCm
                        );
                      }
                    }}
                  />
                </div>
                {!circular && (
                  <div>
                    <label className="field-label">Height (cm)</label>
                    <input
                      type="number"
                      min={0.4}
                      step={diagram.gridStepCm || 0.25}
                      className="text-input mono"
                      value={Number(liveBox.heightCm.toFixed(2))}
                      onChange={(e) => {
                        const h = Math.max(0.4, Number(e.target.value) || 1);
                        if (triangular) {
                          const alt = isQuarterTurn
                            ? h
                            : h * TRIANGLE_ALTITUDE_TO_BASE;
                          setNodeManualSize(
                            singleNode.id,
                            alt,
                            alt * TRIANGLE_BASE_TO_ALTITUDE
                          );
                        } else {
                          setNodeManualSize(singleNode.id, liveBox.widthCm, h);
                        }
                      }}
                    />
                  </div>
                )}
              </div>

              <label className="field-label">LaTeX Font Size</label>
              <select
                className="select-input"
                value={
                  singleNode.style?.fontSize?.replace(/^\\+/, '\\') ??
                  '\\normalsize'
                }
                onChange={(e) =>
                  updateNode(singleNode.id, (n) => ({
                    ...n,
                    style: {
                      ...n.style,
                      fontSize:
                        e.target.value === '\\normalsize'
                          ? undefined
                          : (e.target.value as LatexFontSize),
                    },
                  }))
                }
              >
                <option value={'\\tiny'}>{'\\tiny (5pt)'}</option>
                <option value={'\\scriptsize'}>{'\\scriptsize (7pt)'}</option>
                <option value={'\\footnotesize'}>{'\\footnotesize (8pt)'}</option>
                <option value={'\\small'}>{'\\small (9pt)'}</option>
                <option value={'\\normalsize'}>{'\\normalsize (10pt default)'}</option>
                <option value={'\\large'}>{'\\large (12pt)'}</option>
              </select>
            </div>
          )}

        {singleNode.kind !== 'tap' && singleNode.kind !== 'group_fit' && (
          <div className="panel-section">
            <div className="inspector-header" style={{ marginBottom: 6 }}>
              <span className="section-title" style={{ margin: 0 }}>
                Orientation (Rotate &amp; Flip)
              </span>
              {hasNodeTransform(singleNode) && (
                <button
                  className="mini-pill"
                  title="Reset rotation and flips to 0°"
                  onClick={() => resetNodeTransform(singleNode.id)}
                >
                  Reset
                </button>
              )}
            </div>

            <div className="row-4col">
              <button
                className="btn-secondary"
                title="Rotate 90° CCW (Shift+R)"
                style={{ justifyContent: 'center', padding: '5px 0' }}
                onClick={() => rotateSelectedNodes(90)}
              >
                <RotateCcw size={13} />
              </button>
              <button
                className="btn-secondary"
                title="Rotate 90° CW (R)"
                style={{ justifyContent: 'center', padding: '5px 0' }}
                onClick={() => rotateSelectedNodes(-90)}
              >
                <RotateCw size={13} />
              </button>
              <button
                className={`btn-secondary ${singleNode.flipX ? 'active' : ''}`}
                title="Flip Horizontal (X)"
                style={{ justifyContent: 'center', padding: '5px 0' }}
                onClick={() => flipSelectedNodes('x')}
              >
                <FlipHorizontal2 size={13} />
              </button>
              <button
                className={`btn-secondary ${singleNode.flipY ? 'active' : ''}`}
                title="Flip Vertical (Y)"
                style={{ justifyContent: 'center', padding: '5px 0' }}
                onClick={() => flipSelectedNodes('y')}
              >
                <FlipVertical2 size={13} />
              </button>
            </div>

            <div className="row-2col" style={{ marginTop: 7 }}>
              <div>
                <label className="field-label">Quick Angle</label>
                <select
                  className="select-input"
                  value={String(normalizeRotationDeg(singleNode.rotationDeg))}
                  onChange={(e) =>
                    setNodeRotation(singleNode.id, Number(e.target.value))
                  }
                >
                  <option value="0">0°</option>
                  <option value="90">90° CCW</option>
                  <option value="180">180°</option>
                  <option value="270">270° (90° CW)</option>
                </select>
              </div>
              <div>
                <label className="field-label">Angle (deg)</label>
                <input
                  type="number"
                  step={15}
                  className="text-input mono"
                  value={normalizeRotationDeg(singleNode.rotationDeg)}
                  onChange={(e) =>
                    setNodeRotation(singleNode.id, Number(e.target.value) || 0)
                  }
                />
              </div>
            </div>
          </div>
        )}

        {singleNode.kind === 'sum' && (
          <div className="panel-section">
            <div className="section-title">Summing Junction Style</div>
            <select
              className="select-input"
              value={singleNode.sumVariant ?? 'open'}
              onChange={(e) =>
                updateNode(singleNode.id, (n) => ({
                  ...n,
                  sumVariant: e.target.value as SumVariant,
                }))
              }
            >
              <option value="open">Open Circle + External +/−</option>
              <option value="sigma">Σ Symbol + External +/−</option>
              <option value="crossed">4-Quadrant Crossed Circle</option>
            </select>

            <div style={{ marginTop: 8 }}>
              <label className="field-label">Port Polarities</label>
              {(['west', 'north', 'south', 'east'] as CardinalSide[]).map(
                (side) => {
                  const cur = singleNode.sumSigns?.[side] ?? '';
                  return (
                    <div key={side} className="polarity-row">
                      <span className="polarity-side">{side}</span>
                      <div className="segmented-group">
                        {POLARITIES.map((p) => (
                          <button
                            key={p.label}
                            className={`seg-btn ${cur === p.value ? 'active' : ''}`}
                            onClick={() =>
                              updateNode(singleNode.id, (n) => ({
                                ...n,
                                sumSigns: {
                                  ...n.sumSigns,
                                  [side]: p.value,
                                },
                              }))
                            }
                          >
                            {p.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  );
                }
              )}
            </div>
          </div>
        )}

        {singleNode.kind !== 'tap' &&
          singleNode.kind !== 'io' &&
          singleNode.kind !== 'sum' &&
          singleNode.kind !== 'group_fit' && (
            <div className="panel-section">
              <div className="section-title">MIMO Multi-Port Sides</div>
              <div className="hint-text">
                Grid-aligned <code>[yshift=...]</code> ports keep parallel RF/signal
                wires straight.
              </div>
              <div className="row-2col" style={{ marginTop: 6 }}>
                <button
                  className="btn-secondary"
                  onClick={() => addPortOnSide(singleNode.id, 'west')}
                >
                  <Plus size={12} /> West
                </button>
                <button
                  className="btn-secondary"
                  onClick={() => addPortOnSide(singleNode.id, 'east')}
                >
                  <Plus size={12} /> East
                </button>
                <button
                  className="btn-secondary"
                  onClick={() => addPortOnSide(singleNode.id, 'north')}
                >
                  <Plus size={12} /> North
                </button>
                <button
                  className="btn-secondary"
                  onClick={() => addPortOnSide(singleNode.id, 'south')}
                >
                  <Plus size={12} /> South
                </button>
              </div>
              {(singleNode.ports?.length ?? 0) > 0 && (
                <div className="port-chip-list">
                  {singleNode.ports!.map((p) => (
                    <div key={p.id} className="port-chip">
                      <span>
                        <code>{p.id}</code> ({p.side},{' '}
                        {p.offsetCm >= 0 ? `+${p.offsetCm}` : p.offsetCm}cm)
                      </span>
                      <button
                        className="icon-btn"
                        onClick={() => removePort(singleNode.id, p.id)}
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

        {singleNode.kind !== 'tap' && singleNode.kind !== 'io' && (
          <div className="panel-section">
            <div className="section-title">TikZ Appearance (xcolor)</div>
            <label className="field-label">Fill Tint</label>
            <div className="swatch-grid">
              {FILL_SWATCHES.map((sw) => (
                <button
                  key={sw.label}
                  title={sw.token || 'None'}
                  className={`color-swatch ${(singleNode.style?.fill ?? '') === sw.token ? 'active' : ''}`}
                  style={{
                    background: sw.token
                      ? resolveXcolorToCss(sw.token, '#ffffff')
                      : 'repeating-linear-gradient(45deg,#e4e4e7,#e4e4e7 3px,#fff 3px,#fff 6px)',
                  }}
                  onClick={() =>
                    updateNode(singleNode.id, (n) => ({
                      ...n,
                      style: { ...n.style, fill: sw.token || undefined },
                    }))
                  }
                />
              ))}
            </div>

            <label className="field-label">Stroke Color</label>
            <div className="swatch-grid">
              {STROKE_SWATCHES.map((sw) => (
                <button
                  key={sw.label}
                  title={sw.token || 'Default'}
                  className={`color-swatch ${(singleNode.style?.draw ?? '') === sw.token ? 'active' : ''}`}
                  style={{
                    background: resolveXcolorToCss(sw.token, '#18181b'),
                  }}
                  onClick={() =>
                    updateNode(singleNode.id, (n) => ({
                      ...n,
                      style: { ...n.style, draw: sw.token || undefined },
                    }))
                  }
                />
              ))}
            </div>

            <div className="row-2col" style={{ marginTop: 8 }}>
              <div>
                <label className="field-label">Stroke Width</label>
                <select
                  className="select-input"
                  value={singleNode.style?.lineWidth ?? 'thick'}
                  onChange={(e) =>
                    updateNode(singleNode.id, (n) => ({
                      ...n,
                      style: {
                        ...n.style,
                        lineWidth: e.target.value as LineThickness,
                      },
                    }))
                  }
                >
                  <option value="thin">thin</option>
                  <option value="semithick">semithick</option>
                  <option value="thick">thick</option>
                  <option value="very thick">very thick</option>
                </select>
              </div>
              <div>
                <label className="field-label">Dash Pattern</label>
                <select
                  className="select-input"
                  value={
                    singleNode.style?.lineStyle ??
                    (singleNode.kind === 'group_fit' ? 'dashed' : 'solid')
                  }
                  onChange={(e) =>
                    updateNode(singleNode.id, (n) => ({
                      ...n,
                      style: {
                        ...n.style,
                        lineStyle: e.target.value as 'solid' | 'dashed' | 'dotted',
                      },
                    }))
                  }
                >
                  <option value="solid">solid</option>
                  <option value="dashed">dashed</option>
                  <option value="dotted">dotted</option>
                </select>
              </div>
            </div>
          </div>
        )}

        <PlanningDocEditor
          heading="LLM Planning Spec (@doc)"
          doc={singleNode.doc}
          onChange={(doc) =>
            updateNode(singleNode.id, (n) => ({ ...n, doc }))
          }
        />
      </aside>
    );
  }

  if (selectedEdge) {
    return (
      <aside className="side-panel right-inspector" style={{ width: inspectorWidth }}>
        {tabSwitcher}
        <div className="panel-section">
          <div className="inspector-header">
            <span className="section-title" style={{ margin: 0 }}>
              Wire: <code>{selectedEdge.source.nodeId}</code> →{' '}
              <code>{selectedEdge.target.nodeId}</code>
            </span>
            <button
              className="icon-btn danger"
              title="Delete Wire"
              onClick={deleteSelected}
            >
              <Trash2 size={14} />
            </button>
          </div>

          <button
            className="btn-secondary"
            style={{ width: '100%', justifyContent: 'center', marginBottom: 8 }}
            onClick={() => insertTapOnEdge(selectedEdge.id)}
          >
            <GitBranchPlus size={14} /> Insert Wire Tap / Branch Dot
          </button>

          <label className="field-label">Signal Label (LaTeX)</label>
          <input
            className="text-input mono"
            placeholder="e.g. SPI or $f_{LO} = 24\,\mathrm{GHz}$"
            value={selectedEdge.label ?? ''}
            onChange={(e) =>
              updateEdge(selectedEdge.id, (ed) => ({
                ...ed,
                label: e.target.value || undefined,
              }))
            }
          />

          <div className="row-2col" style={{ marginTop: 8 }}>
            <div>
              <label className="field-label">Routing</label>
              <select
                className="select-input"
                value={selectedEdge.routing}
                onChange={(e) =>
                  updateEdge(selectedEdge.id, (ed) => ({
                    ...ed,
                    routing: e.target.value as 'orthogonal' | 'straight' | 'curved',
                  }))
                }
              >
                <option value="orthogonal">Orthogonal</option>
                <option value="straight">Straight</option>
                <option value="curved">Curved</option>
              </select>
            </div>
            <div>
              <label className="field-label">Arrowhead</label>
              <select
                className="select-input"
                value={selectedEdge.arrow ?? '->'}
                onChange={(e) =>
                  updateEdge(selectedEdge.id, (ed) => ({
                    ...ed,
                    arrow: e.target.value as ArrowTipStyle,
                  }))
                }
              >
                <option value="->">-&gt; (Default)</option>
                <option value="-Latex">-Latex</option>
                <option value="-Stealth">-Stealth</option>
                <option value="<->">&lt;-&gt; Bidirectional</option>
                <option value="none">None (RF Trace/Tap)</option>
              </select>
            </div>
          </div>

          {selectedEdge.routing === 'orthogonal' && (
            <>
              <div className="row-2col" style={{ marginTop: 8 }}>
                <div>
                  <label className="field-label">Corner Operator</label>
                  <select
                    className="select-input"
                    value={selectedEdge.orthHint ?? 'auto'}
                    onChange={(e) =>
                      updateEdge(selectedEdge.id, (ed) => ({
                        ...ed,
                        orthHint: e.target.value as 'auto' | '|-' | '-|',
                        waypoints: [],
                      }))
                    }
                  >
                    <option value="auto">Auto</option>
                    <option value="-|">-| (Horiz then Vert)</option>
                    <option value="|-">|- (Vert then Horiz)</option>
                  </select>
                </div>
                <div>
                  <label className="field-label">Line Pattern</label>
                  <select
                    className="select-input"
                    value={selectedEdge.lineStyle ?? 'solid'}
                    onChange={(e) =>
                      updateEdge(selectedEdge.id, (ed) => ({
                        ...ed,
                        lineStyle: e.target.value as LinePattern,
                      }))
                    }
                  >
                    <option value="solid">solid</option>
                    <option value="dashed">dashed</option>
                    <option value="dotted">dotted</option>
                    <option value="double">double</option>
                  </select>
                </div>
              </div>
              {selectedEdge.waypoints.length > 0 && (
                <button
                  className="btn-secondary"
                  style={{ width: '100%', justifyContent: 'center', marginTop: 8 }}
                  onClick={() => resetEdgeRoute(selectedEdge.id)}
                >
                  Reset Wire Route
                </button>
              )}
              <div className="hint-text" style={{ marginTop: 5 }}>
                Double-click any blue segment handle to reset custom bends.
              </div>
            </>
          )}

          {selectedEdge.routing === 'curved' && (
            <div style={{ marginTop: 8 }}>
              <label className="field-label">
                Bend Angle ({selectedEdge.bendDeg ?? 25}°)
              </label>
              <input
                type="range"
                min={-75}
                max={75}
                value={selectedEdge.bendDeg ?? 25}
                style={{ width: '100%' }}
                onChange={(e) =>
                  updateEdge(selectedEdge.id, (ed) => ({
                    ...ed,
                    bendDeg: Number(e.target.value),
                  }))
                }
              />
            </div>
          )}

          <label
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              fontSize: 12,
              marginTop: 10,
            }}
          >
            <input
              type="checkbox"
              checked={Boolean(selectedEdge.isFeedback)}
              onChange={(e) =>
                updateEdge(selectedEdge.id, (ed) => ({
                  ...ed,
                  isFeedback: e.target.checked,
                }))
              }
            />
            Mark as Feedback Loop Path
          </label>
        </div>

        <PlanningDocEditor
          heading="Signal Contract (@doc)"
          doc={selectedEdge.doc}
          onChange={(doc) =>
            updateEdge(selectedEdge.id, (ed) => ({ ...ed, doc }))
          }
        />
      </aside>
    );
  }

  if (selectedBrace) {
    return (
      <aside className="side-panel right-inspector" style={{ width: inspectorWidth }}>
        <div className="panel-section">
          <div className="inspector-header">
            <span className="section-title" style={{ margin: 0 }}>
              Curly Brace
            </span>
            <button className="icon-btn danger" onClick={deleteSelected}>
              <Trash2 size={14} />
            </button>
          </div>
          <label className="field-label">Brace Label</label>
          <input
            className="text-input"
            value={selectedBrace.label}
            onChange={(e) =>
              updateBrace(selectedBrace.id, { label: e.target.value })
            }
          />
          <label
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              fontSize: 12,
              marginTop: 10,
            }}
          >
            <input
              type="checkbox"
              checked={Boolean(selectedBrace.mirror)}
              onChange={(e) =>
                updateBrace(selectedBrace.id, { mirror: e.target.checked })
              }
            />
            Mirror Brace Direction
          </label>
        </div>
      </aside>
    );
  }

  return (
    <aside className="side-panel right-inspector" style={{ width: inspectorWidth }}>
      {tabSwitcher}
      <div className="panel-section">
        <div className="section-title">Diagram Settings</div>
        <label className="field-label">System / Figure Title</label>
        <input
          className="text-input"
          value={diagram.title ?? ''}
          placeholder="e.g. 5G FMCW Radar Transceiver"
          onChange={(e) =>
            updateDiagramDoc(
              e.target.value || undefined,
              diagram.diagramDoc ?? {}
            )
          }
        />

        <div className="row-2col" style={{ marginTop: 8 }}>
          <div>
            <label className="field-label">Grid Snap</label>
            <select
              className="select-input"
              value={diagram.gridStepCm}
              onChange={(e) => setGridStep(Number(e.target.value))}
            >
              <option value={0.5}>0.50 cm</option>
              <option value={0.25}>0.25 cm</option>
              <option value={0.1}>0.10 cm</option>
              <option value={0}>Free</option>
            </select>
          </div>
          <div>
            <label className="field-label">Arrow Style</label>
            <select
              className="select-input"
              value={diagram.defaultArrow}
              onChange={(e) =>
                commitDiagram({
                  ...diagram,
                  defaultArrow: e.target.value as '-Latex' | '-Stealth' | '->',
                })
              }
            >
              <option value="-Latex">&gt;=Latex</option>
              <option value="-Stealth">&gt;=Stealth</option>
              <option value="->">&gt;=to</option>
            </select>
          </div>
        </div>
      </div>

      <PlanningDocEditor
        heading="System Overview (@diagram-doc)"
        doc={diagram.diagramDoc}
        onChange={(doc) => updateDiagramDoc(diagram.title, doc)}
      />

      {selectedNodeIds.length > 1 && (
        <div className="panel-section">
          <div className="section-title">
            {selectedNodeIds.length} Nodes Selected
          </div>
          <button
            className="btn-danger"
            style={{ width: '100%' }}
            onClick={deleteSelected}
          >
            Delete Selected Nodes
          </button>
        </div>
      )}
    </aside>
  );
};
