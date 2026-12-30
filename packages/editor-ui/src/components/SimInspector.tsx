import React, { useMemo, useState } from 'react';
import {
  type PortTermination,
  type RfBlockModelKind,
  type RfWirelessLink,
  RF_MODEL_LABELS,
  getEffectiveRfModel,
  getNodeConnectedEndpoints,
  getRfPortSpec,
  validateDiagramSim,
} from '@tikz-studio/tikz-core';
import {
  AlertCircle,
  CheckCircle2,
  FolderOpen,
  Pin,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { getHostBridge } from '../bridge/hostBridge.js';
import { useEditorStore } from '../store/editorStore.js';

export const SimInspector: React.FC = () => {
  const {
    diagram,
    selectedNodeIds,
    selectedEdgeId,
    simPartsLibrary,
    simValidation,
    simActiveProbe,
    simPinnedProbes,
    updateNodeSim,
    updateEdgeSim,
    updateDiagramSim,
    requestSimParts,
    requestSimValidate,
    requestSimRun,
    setSelection,
    toggleSimPinnedProbe,
  } = useEditorStore();

  const [partQuery, setPartQuery] = useState('');
  const bridge = getHostBridge();

  const validation = useMemo(
    () => simValidation ?? validateDiagramSim(diagram),
    [simValidation, diagram]
  );

  const singleNode =
    selectedNodeIds.length === 1
      ? diagram.nodes.find((n) => n.id === selectedNodeIds[0])
      : undefined;
  const selectedEdge = selectedEdgeId
    ? diagram.edges.find((e) => e.id === selectedEdgeId)
    : undefined;

  if (singleNode) {
    const model = getEffectiveRfModel(singleNode);
    const sim = singleNode.sim;
    const spec = model ? getRfPortSpec(model) : null;
    const connected = getNodeConnectedEndpoints(diagram, singleNode.id);
    const nodeDiags = validation.diagnostics.filter((d) => d.nodeId === singleNode.id);
    const compatibleParts = simPartsLibrary.filter((p) => {
      if (model && p.category !== model) return false;
      if (!partQuery.trim()) return true;
      const q = partQuery.toLowerCase();
      return (
        p.name.toLowerCase().includes(q) ||
        p.id.toLowerCase().includes(q) ||
        (p.partNumber ?? '').toLowerCase().includes(q)
      );
    });

    const params = (sim?.params ?? {}) as Record<string, unknown>;

    return (
      <div className="sim-inspector-scroll">
        <div className="panel-section">
          <div className="inspector-header">
            <span className="section-title" style={{ margin: 0 }}>
              Sim Node: <code>{singleNode.id}</code>
            </span>
            <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11 }}>
              <input
                type="checkbox"
                checked={sim?.enabled !== false}
                onChange={(e) =>
                  updateNodeSim(singleNode.id, (prev) => ({
                    domain: prev?.domain ?? 'rf',
                    ...prev,
                    enabled: e.target.checked,
                  }))
                }
              />
              Active
            </label>
          </div>

          <div className="row-2col" style={{ marginTop: 6 }}>
            <div>
              <label className="field-label">Domain</label>
              <select
                className="select-input"
                value={sim?.domain ?? 'rf'}
                onChange={(e) =>
                  updateNodeSim(singleNode.id, (prev) => ({
                    ...prev,
                    domain: e.target.value as 'rf' | 'control' | 'flowchart' | 'bridge',
                  }))
                }
              >
                <option value="rf">RF</option>
                <option value="bridge">Bridge (Mixed)</option>
                <option value="control">Control (Phase 2)</option>
                <option value="flowchart">Flowchart (Phase 3)</option>
              </select>
            </div>
            <div>
              <label className="field-label">RF Model</label>
              <select
                className="select-input"
                value={model ?? ''}
                onChange={(e) =>
                  updateNodeSim(singleNode.id, (prev) => ({
                    domain: prev?.domain ?? 'rf',
                    ...prev,
                    rfModel: (e.target.value || undefined) as RfBlockModelKind | undefined,
                  }))
                }
              >
                <option value="">(None / Excluded)</option>
                {(Object.keys(RF_MODEL_LABELS) as RfBlockModelKind[]).map((k) => (
                  <option key={k} value={k}>
                    {RF_MODEL_LABELS[k]}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {nodeDiags.length > 0 && (
            <div className="sim-diag-list" style={{ marginTop: 8 }}>
              {nodeDiags.map((d, i) => (
                <div key={i} className={`sim-diag-item ${d.severity}`}>
                  <AlertCircle size={12} style={{ flexShrink: 0, marginTop: 1 }} />
                  <span>{d.message}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Explicit Port Role Mapper */}
        {model && spec && spec.multiPort && (
          <div className="panel-section">
            <div className="section-title">Explicit Port Role Mapper</div>
            <div className="hint-text" style={{ marginBottom: 6 }}>
              Roles are never guessed from rotation, flips, or arrows. Map every
              connected endpoint explicitly.
            </div>
            {connected.length === 0 ? (
              <div className="hint-text">No wires connected to this node.</div>
            ) : (
              connected.map((ep) => {
                const currentRole = sim?.portRoles?.[ep.endpointKey] ?? '';
                const isErr = !currentRole;
                return (
                  <div
                    key={ep.endpointKey}
                    className={`port-map-row ${isErr ? 'unassigned' : ''}`}
                  >
                    <div className="port-map-info">
                      <code className="port-map-ep">{ep.endpointKey}</code>
                      <span className="port-map-nbr">→ {ep.neighborNodeIds.join(', ')}</span>
                    </div>
                    <select
                      className={`select-input port-map-select ${isErr ? 'error-border' : ''}`}
                      value={currentRole}
                      onChange={(e) => {
                        const role = e.target.value;
                        updateNodeSim(singleNode.id, (prev) => {
                          const nextRoles = { ...(prev?.portRoles ?? {}) };
                          if (role) nextRoles[ep.endpointKey] = role;
                          else delete nextRoles[ep.endpointKey];
                          return {
                            domain: prev?.domain ?? 'rf',
                            ...prev,
                            rfModel: prev?.rfModel ?? model,
                            portRoles: nextRoles,
                          };
                        });
                      }}
                    >
                      <option value="">-- Assign --</option>
                      {spec.allowedRoles.map((r) => (
                        <option key={r} value={r}>
                          {r.toUpperCase()}
                        </option>
                      ))}
                    </select>
                  </div>
                );
              })
            )}

            {/* Unconnected optional port termination */}
            <div style={{ marginTop: 8 }}>
              <label className="field-label">Unconnected Port Termination</label>
              <select
                className="select-input"
                value={sim?.portTerminations?.default?.kind ?? 'matched'}
                onChange={(e) => {
                  const term: PortTermination = {
                    kind: e.target.value as PortTermination['kind'],
                  };
                  updateNodeSim(singleNode.id, (prev) => ({
                    domain: prev?.domain ?? 'rf',
                    ...prev,
                    portTerminations: { ...(prev?.portTerminations ?? {}), default: term },
                  }));
                }}
              >
                <option value="matched">Matched (50 Ω)</option>
                <option value="open">Open Circuit</option>
                <option value="short">Short Circuit</option>
              </select>
            </div>
          </div>
        )}

        {/* Parts Library Picker */}
        {model && (
          <div className="panel-section">
            <div className="inspector-header" style={{ marginBottom: 4 }}>
              <span className="section-title" style={{ margin: 0 }}>
                Parts Library
              </span>
              <button
                className="icon-btn"
                title="Refresh parts-library/"
                onClick={() => requestSimParts(true)}
              >
                <RefreshCw size={12} />
              </button>
            </div>
            <input
              className="text-input"
              placeholder="Filter parts..."
              value={partQuery}
              onChange={(e) => setPartQuery(e.target.value)}
              style={{ marginBottom: 5 }}
            />
            <select
              className="select-input"
              value={sim?.partId ?? ''}
              onChange={(e) =>
                updateNodeSim(singleNode.id, (prev) => ({
                  domain: prev?.domain ?? 'rf',
                  ...prev,
                  rfModel: prev?.rfModel ?? model,
                  partId: e.target.value || undefined,
                }))
              }
            >
              <option value="">(Custom / Default params)</option>
              {compatibleParts.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
        )}

        {/* Key Parameter Overrides */}
        {model && (
          <div className="panel-section">
            <div className="section-title">Parameter Overrides</div>
            {model === 'source' && (
              <div className="row-2col">
                <div>
                  <label className="field-label">Freq (GHz)</label>
                  <input
                    type="number"
                    step={0.05}
                    className="text-input mono"
                    value={
                      params.freqHz !== undefined
                        ? Number(params.freqHz) / 1e9
                        : ''
                    }
                    placeholder="part"
                    onChange={(e) =>
                      updateNodeSim(singleNode.id, (prev) => ({
                        domain: prev?.domain ?? 'rf',
                        ...prev,
                        params: {
                          ...(prev?.params ?? {}),
                          freqHz: e.target.value ? Number(e.target.value) * 1e9 : undefined,
                        },
                      }))
                    }
                  />
                </div>
                <div>
                  <label className="field-label">Power (dBm)</label>
                  <input
                    type="number"
                    step={1}
                    className="text-input mono"
                    value={params.powerDbm !== undefined ? String(params.powerDbm) : ''}
                    placeholder="part"
                    onChange={(e) =>
                      updateNodeSim(singleNode.id, (prev) => ({
                        domain: prev?.domain ?? 'rf',
                        ...prev,
                        params: {
                          ...(prev?.params ?? {}),
                          powerDbm: e.target.value ? Number(e.target.value) : undefined,
                        },
                      }))
                    }
                  />
                </div>
              </div>
            )}

            {model === 'amp' && (
              <div className="row-2col">
                <div>
                  <label className="field-label">Gain (dB)</label>
                  <input
                    type="number"
                    step={0.5}
                    className="text-input mono"
                    value={params.gainDb !== undefined ? String(params.gainDb) : ''}
                    placeholder="part"
                    onChange={(e) =>
                      updateNodeSim(singleNode.id, (prev) => ({
                        domain: prev?.domain ?? 'rf',
                        ...prev,
                        params: {
                          ...(prev?.params ?? {}),
                          gainDb: e.target.value ? Number(e.target.value) : undefined,
                        },
                      }))
                    }
                  />
                </div>
                <div>
                  <label className="field-label">NF (dB)</label>
                  <input
                    type="number"
                    step={0.2}
                    className="text-input mono"
                    value={params.nfDb !== undefined ? String(params.nfDb) : ''}
                    placeholder="part"
                    onChange={(e) =>
                      updateNodeSim(singleNode.id, (prev) => ({
                        domain: prev?.domain ?? 'rf',
                        ...prev,
                        params: {
                          ...(prev?.params ?? {}),
                          nfDb: e.target.value ? Number(e.target.value) : undefined,
                        },
                      }))
                    }
                  />
                </div>
                <div>
                  <label className="field-label">P1dB Out (dBm)</label>
                  <input
                    type="number"
                    step={1}
                    className="text-input mono"
                    value={params.p1dbOutDbm !== undefined ? String(params.p1dbOutDbm) : ''}
                    placeholder="part"
                    onChange={(e) =>
                      updateNodeSim(singleNode.id, (prev) => ({
                        domain: prev?.domain ?? 'rf',
                        ...prev,
                        params: {
                          ...(prev?.params ?? {}),
                          p1dbOutDbm: e.target.value ? Number(e.target.value) : undefined,
                        },
                      }))
                    }
                  />
                </div>
                <div>
                  <label className="field-label">OIP3 (dBm)</label>
                  <input
                    type="number"
                    step={1}
                    className="text-input mono"
                    value={params.oip3Dbm !== undefined ? String(params.oip3Dbm) : ''}
                    placeholder="part"
                    onChange={(e) =>
                      updateNodeSim(singleNode.id, (prev) => ({
                        domain: prev?.domain ?? 'rf',
                        ...prev,
                        params: {
                          ...(prev?.params ?? {}),
                          oip3Dbm: e.target.value ? Number(e.target.value) : undefined,
                        },
                      }))
                    }
                  />
                </div>
              </div>
            )}

            {model === 'attenuator' && (
              <div>
                <label className="field-label">Attenuation (dB)</label>
                <input
                  type="number"
                  step={1}
                  className="text-input mono"
                  value={params.attenuationDb !== undefined ? String(params.attenuationDb) : ''}
                  placeholder="part"
                  onChange={(e) =>
                    updateNodeSim(singleNode.id, (prev) => ({
                      domain: prev?.domain ?? 'rf',
                      ...prev,
                      params: {
                        ...(prev?.params ?? {}),
                        attenuationDb: e.target.value ? Number(e.target.value) : undefined,
                      },
                    }))
                  }
                />
              </div>
            )}

            {/* Touchstone & Custom Python File Pickers */}
            <div style={{ marginTop: 8 }}>
              <label className="field-label">Touchstone (.s1p–.s4p)</label>
              <div className="file-pick-row">
                <input
                  className="text-input mono"
                  placeholder="s-params/part.s2p"
                  value={sim?.touchstonePath ?? ''}
                  onChange={(e) =>
                    updateNodeSim(singleNode.id, (prev) => ({
                      domain: prev?.domain ?? 'rf',
                      ...prev,
                      touchstonePath: e.target.value || undefined,
                    }))
                  }
                />
                <button
                  className="icon-btn"
                  title="Browse Touchstone file"
                  onClick={() =>
                    bridge.send({
                      type: 'sim_browse_file',
                      target: 'touchstone',
                      nodeId: singleNode.id,
                    })
                  }
                >
                  <FolderOpen size={13} />
                </button>
              </div>
            </div>

            {model === 'source' && (
              <div style={{ marginTop: 6 }}>
                <label className="field-label">Phase Noise Mask CSV</label>
                <div className="file-pick-row">
                  <input
                    className="text-input mono"
                    placeholder="offset_hz,dbc_hz"
                    value={sim?.phaseNoiseCsvPath ?? ''}
                    onChange={(e) =>
                      updateNodeSim(singleNode.id, (prev) => ({
                        domain: prev?.domain ?? 'rf',
                        ...prev,
                        phaseNoiseCsvPath: e.target.value || undefined,
                      }))
                    }
                  />
                  <button
                    className="icon-btn"
                    onClick={() =>
                      bridge.send({
                        type: 'sim_browse_file',
                        target: 'phase_noise_csv',
                        nodeId: singleNode.id,
                      })
                    }
                  >
                    <FolderOpen size={13} />
                  </button>
                </div>
              </div>
            )}

            {model === 'custom_py' && (
              <div style={{ marginTop: 6 }}>
                <label className="field-label">Custom Python File</label>
                <div className="file-pick-row">
                  <input
                    className="text-input mono"
                    placeholder="my_block.py"
                    value={sim?.customPy?.file ?? ''}
                    onChange={(e) =>
                      updateNodeSim(singleNode.id, (prev) => ({
                        domain: prev?.domain ?? 'rf',
                        ...prev,
                        rfModel: 'custom_py',
                        customPy: {
                          file: e.target.value,
                          callable: prev?.customPy?.callable ?? 'process_block',
                        },
                      }))
                    }
                  />
                  <button
                    className="icon-btn"
                    onClick={() =>
                      bridge.send({
                        type: 'sim_browse_file',
                        target: 'custom_py',
                        nodeId: singleNode.id,
                      })
                    }
                  >
                    <FolderOpen size={13} />
                  </button>
                </div>
                <label className="field-label">Callable Name</label>
                <input
                  className="text-input mono"
                  value={sim?.customPy?.callable ?? ''}
                  placeholder="process_block"
                  onChange={(e) =>
                    updateNodeSim(singleNode.id, (prev) => ({
                      domain: prev?.domain ?? 'rf',
                      ...prev,
                      rfModel: 'custom_py',
                      customPy: {
                        file: prev?.customPy?.file ?? '',
                        callable: e.target.value,
                      },
                    }))
                  }
                />
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  if (selectedEdge) {
    const probeKey = `edge:${selectedEdge.id}`;
    const isPinned = simPinnedProbes.includes(probeKey);
    const esim = selectedEdge.sim;

    return (
      <div className="sim-inspector-scroll">
        <div className="panel-section">
          <div className="inspector-header">
            <span className="section-title" style={{ margin: 0 }}>
              Wire Probe: <code>{selectedEdge.id}</code>
            </span>
            <button
              className={`mini-pill ${isPinned ? 'active' : ''}`}
              onClick={() => toggleSimPinnedProbe(probeKey)}
            >
              <Pin size={11} style={{ marginRight: 3 }} />
              {isPinned ? 'Pinned' : 'Pin'}
            </button>
          </div>
          <div className="hint-text" style={{ marginBottom: 8 }}>
            {selectedEdge.source.nodeId} → {selectedEdge.target.nodeId}
            {simActiveProbe === probeKey ? ' (active probe)' : ''}
          </div>
          <div className="row-2col">
            <div>
              <label className="field-label">Cable Loss (dB)</label>
              <input
                type="number"
                step={0.1}
                className="text-input mono"
                value={esim?.lossDb ?? 0}
                onChange={(e) =>
                  updateEdgeSim(selectedEdge.id, (prev) => ({
                    ...prev,
                    lossDb: Number(e.target.value) || 0,
                  }))
                }
              />
            </div>
            <div>
              <label className="field-label">Z0 (Ω)</label>
              <input
                type="number"
                step={5}
                className="text-input mono"
                value={esim?.z0Ohm ?? 50}
                onChange={(e) =>
                  updateEdgeSim(selectedEdge.id, (prev) => ({
                    ...prev,
                    z0Ohm: Number(e.target.value) || 50,
                  }))
                }
              />
            </div>
          </div>
          <div className="row-2col" style={{ marginTop: 6 }}>
            <div>
              <label className="field-label">Delay (ns)</label>
              <input
                type="number"
                step={0.1}
                className="text-input mono"
                value={esim?.delayS ? Number((esim.delayS * 1e9).toFixed(4)) : 0}
                onChange={(e) =>
                  updateEdgeSim(selectedEdge.id, (prev) => ({
                    ...prev,
                    delayS: (Number(e.target.value) || 0) * 1e-9,
                  }))
                }
              />
            </div>
            <div>
              <label className="field-label">Length (m)</label>
              <input
                type="number"
                step={0.05}
                className="text-input mono"
                value={esim?.lengthM ?? 0}
                onChange={(e) =>
                  updateEdgeSim(selectedEdge.id, (prev) => ({
                    ...prev,
                    lengthM: Number(e.target.value) || 0,
                  }))
                }
              />
            </div>
          </div>
          <label className="field-label" style={{ marginTop: 6 }}>
            Wire Touchstone (.s2p)
          </label>
          <div className="file-pick-row">
            <input
              className="text-input mono"
              placeholder="s-params/coax.s2p"
              value={esim?.touchstonePath ?? ''}
              onChange={(e) =>
                updateEdgeSim(selectedEdge.id, (prev) => ({
                  ...prev,
                  touchstonePath: e.target.value || undefined,
                }))
              }
            />
            <button
              className="icon-btn"
              onClick={() =>
                bridge.send({
                  type: 'sim_browse_file',
                  target: 'touchstone',
                  edgeId: selectedEdge.id,
                })
              }
            >
              <FolderOpen size={13} />
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Global Diagram Simulation Settings
  const dsim = diagram.diagramSim ?? { activeDomain: 'rf' as const };
  const rf = dsim.rf ?? {};
  const sweep = rf.sweep ?? { mode: 'single' as const };
  const links = rf.wirelessLinks ?? [];
  const antennas = diagram.nodes.filter((n) => n.kind === 'antenna');
  const sources = diagram.nodes.filter(
    (n) => getEffectiveRfModel(n) === 'source'
  );

  const errorCount = validation.diagnostics.filter((d) => d.severity === 'error').length;

  return (
    <div className="sim-inspector-scroll">
      <div className="panel-section">
        <div className="inspector-header" style={{ marginBottom: 6 }}>
          <span className="section-title" style={{ margin: 0 }}>
            Simulation Status
          </span>
          <button className="mini-pill" onClick={requestSimValidate}>
            Validate
          </button>
        </div>
        <div className={`sim-status-banner ${validation.valid ? 'ok' : 'err'}`}>
          {validation.valid ? (
            <>
              <CheckCircle2 size={14} /> Ready to simulate ({dsim.activeDomain.toUpperCase()})
            </>
          ) : (
            <>
              <AlertCircle size={14} /> {errorCount} error{errorCount === 1 ? '' : 's'} — assign ports
            </>
          )}
        </div>
        {validation.diagnostics.length > 0 && (
          <div className="sim-diag-list" style={{ marginTop: 6, maxHeight: 150, overflowY: 'auto' }}>
            {validation.diagnostics.map((d, i) => (
              <button
                key={i}
                className={`sim-diag-item clickable ${d.severity}`}
                onClick={() => {
                  if (d.nodeId) setSelection({ nodeIds: [d.nodeId] });
                  else if (d.edgeId) setSelection({ edgeId: d.edgeId });
                }}
              >
                <AlertCircle size={11} style={{ flexShrink: 0, marginTop: 1 }} />
                <span>{d.message}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="panel-section">
        <div className="section-title">Domain & RF Solver</div>
        <label className="field-label">Active Domain</label>
        <select
          className="select-input"
          value={dsim.activeDomain}
          onChange={(e) =>
            updateDiagramSim((prev) => ({
              ...prev,
              schemaVersion: 1,
              activeDomain: e.target.value as 'rf' | 'control' | 'flowchart',
            }))
          }
        >
          <option value="rf">RF Frequency-Domain + S-Params</option>
          <option value="control">Control Systems (Phase 2)</option>
          <option value="flowchart">Flowcharts (Phase 3)</option>
        </select>

        <div className="row-2col" style={{ marginTop: 6 }}>
          <div>
            <label className="field-label">Z0 (Ω)</label>
            <input
              type="number"
              className="text-input mono"
              value={rf.z0Ohm ?? 50}
              onChange={(e) =>
                updateDiagramSim((prev) => ({
                  ...prev,
                  activeDomain: prev?.activeDomain ?? 'rf',
                  rf: { ...(prev?.rf ?? {}), z0Ohm: Number(e.target.value) || 50 },
                }))
              }
            />
          </div>
          <div>
            <label className="field-label">Temp (K)</label>
            <input
              type="number"
              className="text-input mono"
              value={rf.temperatureK ?? 290}
              onChange={(e) =>
                updateDiagramSim((prev) => ({
                  ...prev,
                  activeDomain: prev?.activeDomain ?? 'rf',
                  rf: { ...(prev?.rf ?? {}), temperatureK: Number(e.target.value) || 290 },
                }))
              }
            />
          </div>
          <div>
            <label className="field-label">RBW (kHz)</label>
            <input
              type="number"
              className="text-input mono"
              value={(rf.bandwidthHz ?? 1e6) / 1e3}
              onChange={(e) =>
                updateDiagramSim((prev) => ({
                  ...prev,
                  activeDomain: prev?.activeDomain ?? 'rf',
                  rf: { ...(prev?.rf ?? {}), bandwidthHz: (Number(e.target.value) || 1000) * 1e3 },
                }))
              }
            />
          </div>
          <div>
            <label className="field-label">Spur Floor (dBm)</label>
            <input
              type="number"
              className="text-input mono"
              value={rf.spurFloorDbm ?? -140}
              onChange={(e) =>
                updateDiagramSim((prev) => ({
                  ...prev,
                  activeDomain: prev?.activeDomain ?? 'rf',
                  rf: { ...(prev?.rf ?? {}), spurFloorDbm: Number(e.target.value) || -140 },
                }))
              }
            />
          </div>
        </div>
      </div>

      {/* Sweep Editor */}
      <div className="panel-section">
        <div className="section-title">Sweep Configuration</div>
        <select
          className="select-input"
          value={sweep.mode}
          onChange={(e) =>
            updateDiagramSim((prev) => ({
              ...prev,
              activeDomain: prev?.activeDomain ?? 'rf',
              rf: {
                ...(prev?.rf ?? {}),
                sweep: {
                  ...(prev?.rf?.sweep ?? {}),
                  mode: e.target.value as typeof sweep.mode,
                  targetNodeId: prev?.rf?.sweep?.targetNodeId ?? sources[0]?.id,
                  start: e.target.value === 'pin_pout' || e.target.value === 'two_tone_imd' ? -30 : 1e9,
                  stop: e.target.value === 'pin_pout' || e.target.value === 'two_tone_imd' ? 10 : 2e9,
                  points: 21,
                },
              },
            }))
          }
        >
          <option value="single">Single Operating Point</option>
          <option value="freq">Frequency Sweep</option>
          <option value="pin_pout">Pin vs Pout Compression</option>
          <option value="two_tone_imd">2-Tone IMD Sweep</option>
          <option value="lo_chirp">LO / Chirp Tuning Sweep</option>
        </select>
        {sweep.mode !== 'single' && (
          <div className="row-2col" style={{ marginTop: 6 }}>
            <div>
              <label className="field-label">Start</label>
              <input
                type="number"
                className="text-input mono"
                value={sweep.start ?? 0}
                onChange={(e) =>
                  updateDiagramSim((prev) => ({
                    ...prev,
                    activeDomain: prev?.activeDomain ?? 'rf',
                    rf: {
                      ...(prev?.rf ?? {}),
                      sweep: { ...(prev?.rf?.sweep ?? { mode: sweep.mode }), start: Number(e.target.value) },
                    },
                  }))
                }
              />
            </div>
            <div>
              <label className="field-label">Stop</label>
              <input
                type="number"
                className="text-input mono"
                value={sweep.stop ?? 10}
                onChange={(e) =>
                  updateDiagramSim((prev) => ({
                    ...prev,
                    activeDomain: prev?.activeDomain ?? 'rf',
                    rf: {
                      ...(prev?.rf ?? {}),
                      sweep: { ...(prev?.rf?.sweep ?? { mode: sweep.mode }), stop: Number(e.target.value) },
                    },
                  }))
                }
              />
            </div>
          </div>
        )}
        <button
          className="btn-primary"
          style={{ width: '100%', justifyContent: 'center', marginTop: 8 }}
          onClick={() => requestSimRun()}
        >
          Run Simulation
        </button>
      </div>

      {/* Wireless / Radar Links */}
      <div className="panel-section">
        <div className="inspector-header" style={{ marginBottom: 4 }}>
          <span className="section-title" style={{ margin: 0 }}>
            Wireless / Radar Links
          </span>
          <button
            className="mini-pill"
            disabled={antennas.length < 2}
            onClick={() => {
              const newLink: RfWirelessLink = {
                id: `link${links.length + 1}`,
                txNodeId: antennas[0].id,
                rxNodeId: antennas[1].id,
                mode: 'radar_target',
                rangeM: 50,
                rcsM2: 1,
                velocityMps: 0,
              };
              updateDiagramSim((prev) => ({
                ...prev,
                activeDomain: prev?.activeDomain ?? 'rf',
                rf: { ...(prev?.rf ?? {}), wirelessLinks: [...links, newLink] },
              }));
            }}
          >
            <Plus size={11} /> Add
          </button>
        </div>
        {links.length === 0 ? (
          <div className="hint-text">No TX→RX links defined.</div>
        ) : (
          links.map((lk, idx) => (
            <div key={lk.id} className="sim-link-card">
              <div className="inspector-header">
                <code style={{ fontSize: 11 }}>{lk.id}</code>
                <button
                  className="icon-btn danger"
                  onClick={() =>
                    updateDiagramSim((prev) => ({
                      ...prev,
                      activeDomain: prev?.activeDomain ?? 'rf',
                      rf: {
                        ...(prev?.rf ?? {}),
                        wirelessLinks: links.filter((_, i) => i !== idx),
                      },
                    }))
                  }
                >
                  <Trash2 size={11} />
                </button>
              </div>
              <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
                {lk.txNodeId} → {lk.rxNodeId} ({lk.mode})
              </div>
              {lk.mode === 'radar_target' && (
                <div className="row-2col" style={{ marginTop: 4 }}>
                  <div>
                    <label className="field-label">Range (m)</label>
                    <input
                      type="number"
                      className="text-input mono"
                      value={lk.rangeM ?? 50}
                      onChange={(e) => {
                        const next = links.slice();
                        next[idx] = { ...lk, rangeM: Number(e.target.value) || 50 };
                        updateDiagramSim((prev) => ({
                          ...prev,
                          activeDomain: prev?.activeDomain ?? 'rf',
                          rf: { ...(prev?.rf ?? {}), wirelessLinks: next },
                        }));
                      }}
                    />
                  </div>
                  <div>
                    <label className="field-label">Vel (m/s)</label>
                    <input
                      type="number"
                      className="text-input mono"
                      value={lk.velocityMps ?? 0}
                      onChange={(e) => {
                        const next = links.slice();
                        next[idx] = { ...lk, velocityMps: Number(e.target.value) || 0 };
                        updateDiagramSim((prev) => ({
                          ...prev,
                          activeDomain: prev?.activeDomain ?? 'rf',
                          rf: { ...(prev?.rf ?? {}), wirelessLinks: next },
                        }));
                      }}
                    />
                  </div>
                </div>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
};
