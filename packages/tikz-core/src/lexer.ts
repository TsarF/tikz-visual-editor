import type { PlanningDoc } from './model.js';
import type {
  DiagramSimConfig,
  EdgeSimConfig,
  NodeSimConfig,
} from './simModel.js';

export interface BalancedMatch {
  content: string;
  endIdx: number;
}

export function extractBalancedBlock(
  text: string,
  openIdx: number,
  openChar: '{' | '[' | '(',
  closeChar: '}' | ']' | ')'
): BalancedMatch | null {
  if (text[openIdx] !== openChar) return null;
  let depth = 0;
  let i = openIdx;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '%') {
      const nl = text.indexOf('\n', i);
      if (nl === -1) break;
      i = nl + 1;
      continue;
    }
    if (ch === openChar) {
      depth++;
    } else if (ch === closeChar) {
      depth--;
      if (depth === 0) {
        return {
          content: text.slice(openIdx + 1, i),
          endIdx: i,
        };
      }
    }
    i++;
  }
  return null;
}

/**
 * Splits a TikZ options list `a=1, b={x, y}, c=[u, v]` on top-level commas only.
 */
export function splitTopLevelCommas(input: string): string[] {
  const parts: string[] = [];
  let braceDepth = 0;
  let bracketDepth = 0;
  let parenDepth = 0;
  let start = 0;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === '\\') {
      i++;
      continue;
    }
    if (ch === '%') {
      const nl = input.indexOf('\n', i);
      if (nl === -1) {
        // Strip trailing comment from final chunk
        const chunk = input.slice(start, i).trim();
        if (chunk) parts.push(chunk);
        return parts;
      }
      i = nl;
      continue;
    }
    if (ch === '{') braceDepth++;
    else if (ch === '}') braceDepth = Math.max(0, braceDepth - 1);
    else if (ch === '[') bracketDepth++;
    else if (ch === ']') bracketDepth = Math.max(0, bracketDepth - 1);
    else if (ch === '(') parenDepth++;
    else if (ch === ')') parenDepth = Math.max(0, parenDepth - 1);
    else if (
      ch === ',' &&
      braceDepth === 0 &&
      bracketDepth === 0 &&
      parenDepth === 0
    ) {
      const chunk = stripLatexComments(input.slice(start, i)).trim();
      if (chunk) parts.push(chunk);
      start = i + 1;
    }
  }

  const tail = stripLatexComments(input.slice(start)).trim();
  if (tail) parts.push(tail);
  return parts;
}

export function stripLatexComments(text: string): string {
  const lines = text.split(/\r?\n/);
  return lines
    .map((line) => {
      for (let i = 0; i < line.length; i++) {
        if (line[i] === '\\') {
          i++;
          continue;
        }
        if (line[i] === '%') {
          return line.slice(0, i);
        }
      }
      return line;
    })
    .join('\n');
}

export type BodyToken =
  | { type: 'diagram_doc'; doc: PlanningDoc }
  | { type: 'entity_doc'; targetId: string; doc: PlanningDoc }
  | { type: 'diagram_sim'; sim: DiagramSimConfig }
  | { type: 'entity_sim'; targetId: string; sim: NodeSimConfig | EdgeSimConfig }
  | { type: 'statement'; raw: string };

export interface TokenizedTikzPicture {
  headerOptionsRaw: string;
  tokens: BodyToken[];
}

const DIAGRAM_DOC_RE = /^%\s*@diagram-doc\s*:\s*(\{.+\})\s*$/;
const ENTITY_DOC_RE = /^%\s*@doc\s+([A-Za-z0-9_:-]+)\s*:\s*(\{.+\})\s*$/;
const DIAGRAM_SIM_RE = /^%\s*@diagram-sim\s*:\s*(\{.+\})\s*$/;
const ENTITY_SIM_RE = /^%\s*@sim\s+([A-Za-z0-9_:-]+)\s*:\s*(\{.+\})\s*$/;

export function tokenizeTikzPicture(source: string): TokenizedTikzPicture {
  const beginTag = '\\begin{tikzpicture}';
  const endTag = '\\end{tikzpicture}';

  const beginIdx = source.indexOf(beginTag);
  if (beginIdx === -1) {
    // Allow parsing bare body statements as well
    return {
      headerOptionsRaw: '',
      tokens: splitBodyTokens(source),
    };
  }

  let cursor = beginIdx + beginTag.length;
  while (cursor < source.length && /\s/.test(source[cursor])) cursor++;

  let headerOptionsRaw = '';
  if (source[cursor] === '[') {
    const headerMatch = extractBalancedBlock(source, cursor, '[', ']');
    if (headerMatch) {
      headerOptionsRaw = headerMatch.content;
      cursor = headerMatch.endIdx + 1;
    }
  }

  const endIdx = source.lastIndexOf(endTag);
  const body =
    endIdx !== -1 && endIdx >= cursor
      ? source.slice(cursor, endIdx)
      : source.slice(cursor);

  return {
    headerOptionsRaw,
    tokens: splitBodyTokens(body),
  };
}

function splitBodyTokens(body: string): BodyToken[] {
  const tokens: BodyToken[] = [];
  let i = 0;
  let stmtBuf = '';
  let braceDepth = 0;
  let bracketDepth = 0;

  const flushStmt = () => {
    const trimmed = stmtBuf.trim();
    if (trimmed) {
      tokens.push({ type: 'statement', raw: trimmed });
    }
    stmtBuf = '';
  };

  while (i < body.length) {
    const ch = body[i];

    if (ch === '\\') {
      stmtBuf += body.slice(i, i + 2);
      i += 2;
      continue;
    }

    if (ch === '%' && braceDepth === 0 && bracketDepth === 0) {
      const nl = body.indexOf('\n', i);
      const commentLine = (
        nl === -1 ? body.slice(i) : body.slice(i, nl)
      ).trim();

      const diagMatch = DIAGRAM_DOC_RE.exec(commentLine);
      if (diagMatch) {
        try {
          const doc = JSON.parse(diagMatch[1]) as PlanningDoc;
          tokens.push({ type: 'diagram_doc', doc });
        } catch {
          // ignore malformed doc comment
        }
      } else {
        const entityMatch = ENTITY_DOC_RE.exec(commentLine);
        if (entityMatch) {
          try {
            const doc = JSON.parse(entityMatch[2]) as PlanningDoc;
            tokens.push({
              type: 'entity_doc',
              targetId: entityMatch[1],
              doc,
            });
          } catch {
            // ignore malformed doc comment
          }
        } else {
          const diagSimMatch = DIAGRAM_SIM_RE.exec(commentLine);
          if (diagSimMatch) {
            try {
              const sim = JSON.parse(diagSimMatch[1]) as DiagramSimConfig;
              tokens.push({ type: 'diagram_sim', sim });
            } catch {
              // ignore malformed sim comment
            }
          } else {
            const entitySimMatch = ENTITY_SIM_RE.exec(commentLine);
            if (entitySimMatch) {
              try {
                const sim = JSON.parse(entitySimMatch[2]) as
                  | NodeSimConfig
                  | EdgeSimConfig;
                tokens.push({
                  type: 'entity_sim',
                  targetId: entitySimMatch[1],
                  sim,
                });
              } catch {
                // ignore malformed sim comment
              }
            }
          }
        }
      }

      if (nl === -1) break;
      i = nl + 1;
      continue;
    }

    if (ch === '%' && (braceDepth > 0 || bracketDepth > 0)) {
      const nl = body.indexOf('\n', i);
      if (nl === -1) break;
      i = nl + 1;
      continue;
    }

    if (ch === '{') braceDepth++;
    else if (ch === '}') braceDepth = Math.max(0, braceDepth - 1);
    else if (ch === '[') bracketDepth++;
    else if (ch === ']') bracketDepth = Math.max(0, bracketDepth - 1);

    stmtBuf += ch;

    if (ch === ';' && braceDepth === 0 && bracketDepth === 0) {
      flushStmt();
    }

    i++;
  }

  flushStmt();
  return tokens;
}
