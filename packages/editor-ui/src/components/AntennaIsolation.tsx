import React from 'react';
import { type RfWirelessLink, nextWirelessLinkId } from '@tikz-studio/tikz-core';
import { Plus, Trash2 } from 'lucide-react';
import { useEditorStore } from '../store/editorStore.js';
import { NumField } from './NumField.js';

/** TX-to-RX leakage per antenna pair, stored as wireless links with mode `isolation`. */
export const AntennaIsolation: React.FC = () => {
  const { diagram, simResult, updateDiagramSim } = useEditorStore();
  const antennas = diagram.nodes.filter((n) => n.kind === 'antenna' || n.sim?.rfModel === 'antenna');
  if (antennas.length < 2) return null;

  const links = diagram.diagramSim?.rf?.wirelessLinks ?? [];
  const setLinks = (next: RfWirelessLink[]) =>
    updateDiagramSim((prev) => ({
      ...prev,
      activeDomain: prev?.activeDomain ?? 'rf',
      rf: { ...(prev?.rf ?? {}), wirelessLinks: next },
    }));
  const patch = (idx: number, values: Partial<RfWirelessLink>) =>
    setLinks(links.map((l, i) => (i === idx ? { ...l, ...values } : l)));

  const rows = links.map((link, idx) => ({ link, idx })).filter((r) => r.link.mode === 'isolation');
  const taken = new Set(rows.map((r) => `${r.link.txNodeId}>${r.link.rxNodeId}`));

  // Offer the pairs already used by radar links first, then diagram order.
  const candidates: Array<[string, string]> = links
    .filter((l) => l.mode !== 'isolation')
    .map((l) => [l.txNodeId, l.rxNodeId]);
  if (candidates.length === 0) candidates.push([antennas[0].id, antennas[1].id]);
  for (const a of antennas) for (const b of antennas) candidates.push([a.id, b.id]);
  const nextPair = candidates.find(
    ([tx, rx]) => tx !== rx && !taken.has(`${tx}>${rx}`) && !taken.has(`${rx}>${tx}`)
  );

  const leakOf = (id: string): number | undefined => {
    const hit = simResult?.ok ? simResult.wirelessLinks?.find((l) => l.id === id) : undefined;
    return typeof hit?.rxPowerDbm === 'number' ? hit.rxPowerDbm : undefined;
  };

  return (
    <div className="panel-section">
      <div className="inspector-header" style={{ marginBottom: 4 }}>
        <span className="section-title" style={{ margin: 0 }}>
          Antenna Isolation
        </span>
        <button
          className="mini-pill"
          aria-label="Add antenna isolation"
          disabled={!nextPair}
          onClick={() =>
            nextPair &&
            setLinks([
              ...links,
              {
                id: nextWirelessLinkId(rows.map((r) => r.link), 'iso'),
                txNodeId: nextPair[0],
                rxNodeId: nextPair[1],
                mode: 'isolation',
                isolationDb: 40,
                distanceM: 0.3,
              },
            ])
          }
        >
          <Plus size={11} /> Add
        </button>
      </div>
      {rows.length === 0 && (
        <div className="hint-text">Not set: no TX signal leaks straight into RX.</div>
      )}
      {rows.map(({ link, idx }) => {
        const leak = leakOf(link.id);
        return (
          <div key={`${link.id}-${idx}`} className="sim-link-card">
            <div className="inspector-header">
              <code style={{ fontSize: 11 }}>{link.id}</code>
              <button
                className="icon-btn danger"
                aria-label={`Remove ${link.id}`}
                onClick={() => setLinks(links.filter((_, i) => i !== idx))}
              >
                <Trash2 size={11} />
              </button>
            </div>
            <div className="row-2col">
              {(['txNodeId', 'rxNodeId'] as const).map((key) => (
                <div key={key}>
                  <label className="field-label">{key === 'txNodeId' ? 'From (TX)' : 'To (RX)'}</label>
                  <select
                    className="select-input"
                    aria-label={key === 'txNodeId' ? 'Leak from' : 'Leak to'}
                    value={link[key]}
                    onChange={(e) => {
                      const other = key === 'txNodeId' ? 'rxNodeId' : 'txNodeId';
                      // Picking the antenna used at the other end swaps the two.
                      patch(
                        idx,
                        e.target.value === link[other]
                          ? { [key]: e.target.value, [other]: link[key] }
                          : { [key]: e.target.value }
                      );
                    }}
                  >
                    {antennas.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.id}
                      </option>
                    ))}
                  </select>
                </div>
              ))}
              <NumField
                label="Isolation (dB)"
                title="Port to port, as a positive number: -S21 measured between the two antenna connectors. Antenna gain is already included."
                value={link.isolationDb}
                isValid={(v) => v >= 0}
                onCommit={(v) => patch(idx, { isolationDb: v })}
              />
              <NumField
                label="Path length (m)"
                title="Length of the leakage path, about the antenna spacing. Sets its delay, and so its beat frequency."
                value={link.distanceM ?? 0}
                isValid={(v) => v >= 0}
                onCommit={(v) => patch(idx, { distanceM: v })}
              />
            </div>
            {leak !== undefined && (
              <div className="hint-text" style={{ marginTop: 6 }}>
                Last run: {leak.toFixed(1)} dBm leaked into {link.rxNodeId}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
};
