import React, { useLayoutEffect, useMemo, useRef } from 'react';
import {
  FONT_SIZE_PT,
  type LatexFontSize,
  type SizeCm,
  TEX_PT_PER_CM,
  getLatexFontOpticalScaleX,
  getLatexFontSizeToken,
} from '@tikz-studio/tikz-core';
import katex from 'katex';
import 'katex/dist/katex.min.css';

export const CM_TO_PX = 60;
/** Exact pixel size of 1 TeX pt when 1 cm = 60 px (60 / 28.45274 ≈ 2.1088 px/pt; 10pt = 21.09px) */
export const PX_PER_TEX_PT = CM_TO_PX / TEX_PT_PER_CM;

interface KatexLabelProps {
  latex: string;
  macros?: Record<string, string>;
  /** Base TeX font size in pt (default 10pt = \normalsize in standalone class) */
  baseFontPt?: number;
  color?: string;
  /** When set (Manual block resize mode), wraps text inside this width in cm matching TikZ `text width=...` */
  wrapWidthCm?: number;
  onMeasuredSizeCm?: (size: SizeCm) => void;
}

const SIZE_PREFIX_RE =
  /^\\(tiny|scriptsize|footnotesize|small|normalsize|large)\b\s*/;
const MATH_SIZE_CMD_RE =
  /^\\(tiny|scriptsize|footnotesize|small|normalsize|large|Large|LARGE|huge|Huge)\b/;

/**
 * Renders mixed LaTeX prose + `$math$` spans in exact Computer Modern (`KaTeX_Main`)
 * calibrated to TeX physical units (`10pt` = `21.09px` at `1cm = 60px`) so SVG and
 * `pdflatex` share identical glyph widths and line wrapping.
 */
export const KatexLabel: React.FC<KatexLabelProps> = ({
  latex,
  macros,
  baseFontPt = 10,
  color = '#18181b',
  wrapWidthCm,
  onMeasuredSizeCm,
}) => {
  const measureRef = useRef<HTMLDivElement | null>(null);

  const { html, effectiveFontPt, opticalScaleX, isPureSingleMath } = useMemo(() => {
    if (!latex || !latex.trim()) {
      return {
        html: '',
        effectiveFontPt: baseFontPt,
        opticalScaleX: getLatexFontOpticalScaleX(baseFontPt),
        isPureSingleMath: false,
      };
    }
    let cleaned = latex.trim();
    let pt = baseFontPt;

    const sizeMatch = SIZE_PREFIX_RE.exec(cleaned);
    if (sizeMatch) {
      const tok = `\\${sizeMatch[1]}` as LatexFontSize;
      if (FONT_SIZE_PT[tok]) pt = FONT_SIZE_PT[tok];
      cleaned = cleaned.slice(sizeMatch[0].length).trim();
    }

    const sizeToken = getLatexFontSizeToken(pt);
    const optX = getLatexFontOpticalScaleX(pt);
    const segments = cleaned.split(/(\$[^$]+\$)/g).filter(Boolean);
    const singleMath =
      segments.length === 1 &&
      segments[0].startsWith('$') &&
      segments[0].endsWith('$') &&
      segments[0].length >= 2;

    const rendered = segments
      .map((seg) => {
        if (seg.startsWith('$') && seg.endsWith('$') && seg.length >= 2) {
          const expr = seg.slice(1, -1);
          const hasExplicitSize = MATH_SIZE_CMD_RE.test(expr.trim());
          const useMathRoot = sizeToken !== '\\normalsize' && !hasExplicitSize;
          const katexExpr = useMathRoot ? `{${sizeToken} ${expr}}` : expr;
          try {
            const kHtml = katex.renderToString(katexExpr, {
              throwOnError: false,
              displayMode: false,
              macros: macros ? { ...macros } : undefined,
            });
            if (useMathRoot) {
              return `<span class="tikz-katex-math-root" style="font-size:${(10 / pt).toFixed(5)}em">${kHtml}</span>`;
            }
            return kHtml;
          } catch {
            return escapeHtml(expr);
          }
        }
        return escapeHtml(
          seg.replace(/\\&/g, '&').replace(/\\_/g, '_').replace(/%/g, '')
        ).replace(/\\\\/g, '<br/>');
      })
      .join('');

    return {
      html: rendered,
      effectiveFontPt: pt,
      opticalScaleX: optX,
      isPureSingleMath: singleMath,
    };
  }, [latex, macros, baseFontPt]);

  const wrapPx =
    wrapWidthCm !== undefined && !isPureSingleMath
      ? Math.max(20, (wrapWidthCm * CM_TO_PX) / opticalScaleX)
      : undefined;

  useLayoutEffect(() => {
    if (!onMeasuredSizeCm) return;
    const el = measureRef.current;
    if (!el || !html) {
      onMeasuredSizeCm({ widthCm: 0, heightCm: 0 });
      return;
    }
    // offsetWidth / scrollWidth / offsetHeight are in unzoomed local SVG CSS pixels (60px = 1cm).
    // Inspect .katex-html visual ink bounds because tall \frac glyphs can overflow line-height,
    // and use .strut heights so 2em math-root wrappers never inflate height for small math like \tiny $K$.
    let wPx =
      (wrapPx ? el.offsetWidth : Math.max(el.offsetWidth, el.scrollWidth)) *
      opticalScaleX;
    let hPx = Math.max(el.offsetHeight, el.scrollHeight);

    const elRect = el.getBoundingClientRect();
    const domScale =
      elRect.height > 0 && el.offsetHeight > 0
        ? elRect.height / el.offsetHeight
        : 1;
    if (domScale > 0.05) {
      if (!wrapPx && elRect.width > 0) {
        wPx = Math.max(wPx, elRect.width / domScale);
      }
      const katexNodes = el.querySelectorAll('.katex-html');
      katexNodes.forEach((kn) => {
        const kr = kn.getBoundingClientRect();
        if (!wrapPx) {
          wPx = Math.max(wPx, kr.width / domScale);
        }
        const struts = kn.querySelectorAll('.strut');
        if (struts.length > 0) {
          let maxStrutH = 0;
          struts.forEach((st) => {
            const sr = st.getBoundingClientRect();
            maxStrutH = Math.max(maxStrutH, sr.height / domScale);
          });
          if (maxStrutH > 0) {
            hPx = Math.max(hPx, maxStrutH);
          }
        } else {
          hPx = Math.max(hPx, kr.height / domScale);
        }
      });
    }

    onMeasuredSizeCm({
      widthCm: Number((wPx / CM_TO_PX).toFixed(4)),
      heightCm: Number((hPx / CM_TO_PX).toFixed(4)),
    });
  }, [html, effectiveFontPt, opticalScaleX, wrapPx, onMeasuredSizeCm]);

  if (!html) return null;

  const fontSizePx = effectiveFontPt * PX_PER_TEX_PT;

  return (
    <div
      ref={measureRef}
      className="tikz-katex-label"
      style={{
        fontSize: `${fontSizePx.toFixed(2)}px`,
        color,
        lineHeight: 1.18,
        textAlign: 'center',
        userSelect: 'none',
        pointerEvents: 'none',
        fontFamily: 'KaTeX_Main, "Latin Modern Roman", Georgia, serif',
        display: 'inline-block',
        width: wrapPx ? `${wrapPx.toFixed(1)}px` : 'max-content',
        maxWidth: wrapPx ? `${wrapPx.toFixed(1)}px` : undefined,
        whiteSpace: wrapPx ? 'normal' : 'nowrap',
        overflowWrap: wrapPx ? 'break-word' : undefined,
        wordBreak: wrapPx ? 'break-word' : undefined,
        transform: opticalScaleX !== 1 ? `scaleX(${opticalScaleX})` : undefined,
        transformOrigin: 'center center',
      }}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
};

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}
