import React, { useState } from 'react';

interface NumFieldProps {
  label: string;
  /** Value in SI units; shown divided by `scale`. */
  value: number | undefined;
  scale?: number;
  placeholder?: string;
  title?: string;
  disabled?: boolean;
  /** Values this rejects stay as text while typing and are never committed. */
  isValid?: (v: number) => boolean;
  /** Called with undefined when cleared, if `clearable`. */
  onCommit: (v: number | undefined) => void;
  clearable?: boolean;
}

/**
 * Number input that keeps what you type until it parses to a valid value, so entries that pass
 * through an invalid state ("0" on the way to "0.01") are not replaced mid-keystroke.
 */
export const NumField: React.FC<NumFieldProps> = ({
  label,
  value,
  scale = 1,
  placeholder,
  title,
  disabled,
  isValid = () => true,
  onCommit,
  clearable = false,
}) => {
  const [draft, setDraft] = useState<string | null>(null);
  const shown = value === undefined ? '' : String(Number((value / scale).toPrecision(9)));
  const parsed = draft === null || draft.trim() === '' ? undefined : Number(draft) * scale;
  const bad =
    draft !== null &&
    (parsed === undefined ? !clearable : !Number.isFinite(parsed) || !isValid(parsed));

  return (
    <div>
      <label className="field-label" title={title}>
        {label}
      </label>
      <input
        type="number"
        step="any"
        aria-label={label}
        className={`text-input mono ${bad ? 'error-border' : ''}`}
        value={draft ?? shown}
        placeholder={placeholder}
        title={title}
        disabled={disabled}
        onChange={(e) => {
          const text = e.target.value;
          setDraft(text);
          if (text.trim() === '') {
            // Browsers also report '' for half-typed numbers such as "-" or "1e".
            if (clearable && !e.target.validity.badInput) onCommit(undefined);
            return;
          }
          const next = Number(text) * scale;
          if (Number.isFinite(next) && isValid(next)) onCommit(next);
        }}
        onBlur={() => setDraft(null)}
      />
    </div>
  );
};
