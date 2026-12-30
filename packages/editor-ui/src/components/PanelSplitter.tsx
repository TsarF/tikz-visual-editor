import React, { useEffect, useRef, useState } from 'react';

interface PanelSplitterProps {
  orientation: 'vertical' | 'horizontal';
  onDragStart: () => number;
  onDragDelta: (startVal: number, deltaPx: number) => void;
  onDoubleClick?: () => void;
  title?: string;
}

export const PanelSplitter: React.FC<PanelSplitterProps> = ({
  orientation,
  onDragStart,
  onDragDelta,
  onDoubleClick,
  title,
}) => {
  const [dragging, setDragging] = useState(false);
  const dragStateRef = useRef<{ startCoord: number; startVal: number } | null>(
    null
  );

  useEffect(() => {
    if (!dragging) return;

    const prevUserSelect = document.body.style.userSelect;
    const prevCursor = document.body.style.cursor;
    document.body.style.userSelect = 'none';
    document.body.style.cursor =
      orientation === 'vertical' ? 'col-resize' : 'row-resize';

    const finish = () => {
      dragStateRef.current = null;
      setDragging(false);
    };

    const onMove = (e: MouseEvent) => {
      if (e.buttons === 0) {
        finish();
        return;
      }
      const st = dragStateRef.current;
      if (!st) return;
      const curCoord = orientation === 'vertical' ? e.clientX : e.clientY;
      onDragDelta(st.startVal, curCoord - st.startCoord);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', finish);
    window.addEventListener('blur', finish);
    return () => {
      document.body.style.userSelect = prevUserSelect;
      document.body.style.cursor = prevCursor;
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', finish);
      window.removeEventListener('blur', finish);
    };
  }, [dragging, onDragDelta, orientation]);

  return (
    <div
      role="separator"
      aria-orientation={orientation}
      title={title ?? 'Drag to resize (double-click to reset)'}
      className={`panel-splitter panel-splitter-${orientation}${dragging ? ' dragging' : ''}`}
      onMouseDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        dragStateRef.current = {
          startCoord: orientation === 'vertical' ? e.clientX : e.clientY,
          startVal: onDragStart(),
        };
        setDragging(true);
      }}
      onDoubleClick={(e) => {
        e.stopPropagation();
        onDoubleClick?.();
      }}
    />
  );
};
