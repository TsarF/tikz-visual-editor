import React, { useMemo, useState } from 'react';
import { type NodeKind, NODE_PRESETS } from '@tikz-studio/tikz-core';
import {
  ArrowUpRight,
  Brackets,
  ChevronDown,
  ChevronRight,
  CornerDownRight,
  FolderPlus,
  GripVertical,
  MousePointer2,
  Search,
  Spline,
  X,
} from 'lucide-react';
import { type ActiveTool, useEditorStore } from '../store/editorStore.js';

const RF_KINDS: NodeKind[] = [
  'rf_amp',
  'vga',
  'mixer',
  'lo',
  'vco',
  'pll_vco',
  'chirp',
  'lpf',
  'bpf',
  'hpf',
  'antenna',
  'circulator',
  'coupler',
  'splitter',
  'fixed_attenuator',
  'attenuator',
  'rf_switch',
  'phase_shifter',
  'freq_mult',
  'adc',
  'dac',
];

const CONTROL_KINDS: NodeKind[] = [
  'block',
  'sum',
  'gain',
  'integrator',
  'delay',
  'product',
  'mux',
  'io',
  'tap',
];

const ICON_KINDS: NodeKind[] = [
  'saturation',
  'deadzone',
  'switch',
  'step',
  'sine',
];

const ARCH_KINDS: NodeKind[] = [
  'rounded_block',
  'decision',
  'state',
  'accepting_state',
  'cylinder',
  'parallelogram',
];

export const Palette: React.FC = () => {
  const {
    activeTool,
    setActiveTool,
    selectedNodeIds,
    wrapSelectedInSubsystem,
    showPalette,
    paletteWidth,
  } = useEditorStore();

  const [query, setQuery] = useState('');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({
    icons: true,
    arch: true,
  });

  const q = query.trim().toLowerCase();

  const filterKinds = useMemo(
    () => (list: NodeKind[]) =>
      !q
        ? list
        : list.filter((k) => {
            const spec = NODE_PRESETS[k];
            return (
              spec.displayName.toLowerCase().includes(q) ||
              k.toLowerCase().includes(q) ||
              spec.styleName.toLowerCase().includes(q)
            );
          }),
    [q]
  );

  if (!showPalette) return null;

  const toggleSection = (key: string) =>
    setCollapsed((prev) => ({ ...prev, [key]: !prev[key] }));

  const renderNodeButton = (kind: NodeKind) => {
    const spec = NODE_PRESETS[kind];
    const active = activeTool === kind;
    return (
      <button
        key={kind}
        draggable
        onDragStart={(e) => {
          e.dataTransfer.setData('application/x-tikz-node-kind', kind);
          e.dataTransfer.effectAllowed = 'copy';
        }}
        className={`palette-btn ${active ? 'active' : ''}`}
        onClick={() => setActiveTool(kind)}
        title={`Drag onto canvas or click to place ${spec.displayName}${spec.hotkey ? ` (${spec.hotkey})` : ''}`}
      >
        <span className="palette-item-left">
          <GripVertical size={11} className="drag-grip-icon" />
          <span className="palette-btn-label">{spec.displayName}</span>
        </span>
        {spec.hotkey && <kbd className="hotkey-badge">{spec.hotkey}</kbd>}
      </button>
    );
  };

  const renderToolBtn = (
    tool: ActiveTool,
    label: string,
    icon: React.ReactNode,
    hotkey?: string
  ) => (
    <button
      key={tool}
      className={`palette-btn ${activeTool === tool ? 'active' : ''}`}
      onClick={() => setActiveTool(tool)}
    >
      <span style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
        {icon}
        <span>{label}</span>
      </span>
      {hotkey && <kbd className="hotkey-badge">{hotkey}</kbd>}
    </button>
  );

  const renderCategory = (
    key: string,
    title: string,
    kinds: NodeKind[]
  ) => {
    const filtered = filterKinds(kinds);
    if (q && filtered.length === 0) return null;
    const isOpen = q ? true : !collapsed[key];

    return (
      <div className="panel-section" key={key}>
        <button
          className="accordion-header"
          onClick={() => toggleSection(key)}
        >
          <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            {isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            <span>{title}</span>
          </span>
          <span className="accordion-count">{filtered.length}</span>
        </button>
        {isOpen && (
          <div style={{ marginTop: 4 }}>
            {filtered.map(renderNodeButton)}
          </div>
        )}
      </div>
    );
  };

  return (
    <aside className="side-panel left-palette" style={{ width: paletteWidth }}>
      {/* Sticky Filter Search Box */}
      <div className="palette-search-box">
        <Search size={13} className="palette-search-icon" />
        <input
          className="palette-search-input"
          placeholder="Search RF, filters, blocks..."
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {query && (
          <button
            className="palette-search-clear"
            onClick={() => setQuery('')}
            title="Clear filter"
          >
            <X size={12} />
          </button>
        )}
      </div>

      {!q && (
        <div className="panel-section">
          <div className="section-title">Select & Wires</div>
          {renderToolBtn(
            'select',
            'Select / Move',
            <MousePointer2 size={14} />,
            'V'
          )}
          {renderToolBtn(
            'wire_orth',
            'Orthogonal Wire',
            <CornerDownRight size={14} />,
            'W'
          )}
          {renderToolBtn(
            'wire_straight',
            'Straight Arrow',
            <ArrowUpRight size={14} />
          )}
          {renderToolBtn('wire_curved', 'Curved Arc', <Spline size={14} />)}
        </div>
      )}

      {renderCategory('rf', 'RF, Microwave & Radar', RF_KINDS)}
      {renderCategory('control', 'Control & Signal', CONTROL_KINDS)}
      {renderCategory('icons', 'Nonlinear & Sources', ICON_KINDS)}
      {renderCategory('arch', 'Architecture & FSM', ARCH_KINDS)}

      <div className="panel-section">
        <div className="section-title">Groups & Annotations</div>
        <button
          className="palette-btn"
          disabled={selectedNodeIds.length === 0}
          onClick={() => wrapSelectedInSubsystem('Subsystem')}
          title="Select nodes first, then wrap in a TikZ fit=(...) subsystem container (Ctrl+G)"
        >
          <span style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
            <FolderPlus size={14} />
            <span>Wrap Fit Group</span>
          </span>
          <kbd className="hotkey-badge">^G</kbd>
        </button>
        {renderNodeButton('text')}
        {renderToolBtn('brace', 'Curly Brace', <Brackets size={14} />)}
      </div>
    </aside>
  );
};
