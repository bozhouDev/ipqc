'use client';

import type { ReactNode } from 'react';

export type InlineToken =
  | { type: 'text'; value: string }
  | { type: 'code'; value: string }
  | { type: 'strong'; value: string }
  | { type: 'em'; value: string }
  | { type: 'link'; label: string; href: string };

export type TableAlign = 'left' | 'center' | 'right';

export type MarkdownBlock =
  | { type: 'heading'; level: 1 | 2 | 3 | 4; text: string }
  | {
      type: 'table';
      headers: string[];
      alignments: TableAlign[];
      rows: string[][];
    }
  | { type: 'blockquote'; lines: string[] }
  | { type: 'list'; items: string[] }
  | { type: 'paragraph'; text: string };

function isSafeLinkHref(href: string): boolean {
  const trimmed = href.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/')) return !trimmed.startsWith('//');
  try {
    const u = new URL(trimmed);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) {
    trimmed = trimmed.slice(0, -1);
  }
  const cells: string[] = [];
  let current = '';
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === '\\' && trimmed[i + 1] === '|') {
      current += '|';
      i += 1;
      continue;
    }
    if (ch === '|') {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

function parseTableSeparatorRow(line: string): TableAlign[] | null {
  const trimmed = line.trim();
  if (!trimmed.includes('|')) return null;
  const cells = splitTableRow(trimmed);
  if (cells.length === 0) return null;
  const alignments: TableAlign[] = [];
  for (const cell of cells) {
    if (!/^:?-{3,}:?$/.test(cell)) {
      return null;
    }
    if (cell.startsWith(':') && cell.endsWith(':')) {
      alignments.push('center');
    } else if (cell.endsWith(':')) {
      alignments.push('right');
    } else {
      alignments.push('left');
    }
  }
  return alignments;
}

function isTableRowLine(line: string): boolean {
  const trimmed = line.trim();
  return trimmed.startsWith('|') && trimmed.endsWith('|') && trimmed.length >= 2;
}

/**
 * 解析 Markdown 块级结构（标题、GFM 表格、引用块、列表、段落）。
 * 纯函数实现，零第三方依赖，不依赖 dangerouslySetInnerHTML。
 */
export function parseMarkdownBlocks(markdown: string): MarkdownBlock[] {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // 1. Heading (# .. ####)
    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      blocks.push({
        type: 'heading',
        level: headingMatch[1].length as 1 | 2 | 3 | 4,
        text: headingMatch[2].trim(),
      });
      i += 1;
      continue;
    }

    // 2. GFM Table (header row + separator row + 0..N body rows)
    if (isTableRowLine(trimmed) && i + 1 < lines.length) {
      const alignments = parseTableSeparatorRow(lines[i + 1]);
      if (alignments) {
        const headers = splitTableRow(trimmed);
        const rows: string[][] = [];
        i += 2;
        while (i < lines.length && isTableRowLine(lines[i])) {
          rows.push(splitTableRow(lines[i]));
          i += 1;
        }
        blocks.push({
          type: 'table',
          headers,
          alignments,
          rows,
        });
        continue;
      }
    }

    // 3. Blockquote (consecutive > lines)
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        const content = lines[i].trim().replace(/^>\s?/, '');
        if (content) quoteLines.push(content);
        i += 1;
      }
      if (quoteLines.length > 0) {
        blocks.push({ type: 'blockquote', lines: quoteLines });
      }
      continue;
    }

    // 4. Unordered list (- / * followed by space)
    if (/^[-*]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*]\s+/, ''));
        i += 1;
      }
      blocks.push({ type: 'list', items });
      continue;
    }

    // 5. Paragraph (merge contiguous plain lines)
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^#{1,4}\s+/.test(lines[i].trim()) &&
      !lines[i].trim().startsWith('>') &&
      !/^[-*]\s+/.test(lines[i].trim()) &&
      !(isTableRowLine(lines[i]) && i + 1 < lines.length && parseTableSeparatorRow(lines[i + 1]))
    ) {
      paraLines.push(lines[i].trim());
      i += 1;
    }
    if (paraLines.length > 0) {
      blocks.push({ type: 'paragraph', text: paraLines.join(' ') });
    }
  }

  return blocks;
}

/**
 * 解析行内 Markdown 语法（反引号代码、安全链接、粗体、斜体），
 * 刻意保护 IP/PTR 脱敏用的连续星号（如 `***`、`203.0.113.***`、`***.16clouds.com`），避免误判为斜体或粗体。
 */
export function parseInlineTokens(text: string): InlineToken[] {
  const tokens: InlineToken[] = [];
  let pos = 0;

  const pushText = (chunk: string) => {
    if (!chunk) return;
    const prev = tokens[tokens.length - 1];
    if (prev && prev.type === 'text') {
      prev.value += chunk;
    } else {
      tokens.push({ type: 'text', value: chunk });
    }
  };

  while (pos < text.length) {
    const ch = text[pos];

    // 1. Inline code: `...`
    if (ch === '`') {
      const end = text.indexOf('`', pos + 1);
      if (end > pos + 1) {
        tokens.push({ type: 'code', value: text.slice(pos + 1, end) });
        pos = end + 1;
        continue;
      }
    }

    // 2. Link: [label](href)
    if (ch === '[') {
      const closeBracket = text.indexOf(']', pos + 1);
      if (closeBracket > pos + 1 && text[closeBracket + 1] === '(') {
        const closeParen = text.indexOf(')', closeBracket + 2);
        if (closeParen > closeBracket + 2) {
          const label = text.slice(pos + 1, closeBracket);
          const href = text.slice(closeBracket + 2, closeParen).trim();
          if (isSafeLinkHref(href)) {
            tokens.push({ type: 'link', label, href });
            pos = closeParen + 1;
            continue;
          }
        }
      }
    }

    // 3. Preserve masked runs of 3+ asterisks (e.g. `***`, `***.16clouds.com`) as literal text
    if (ch === '*' && text[pos + 1] === '*' && text[pos + 2] === '*') {
      let runEnd = pos + 3;
      while (runEnd < text.length && text[runEnd] === '*') {
        runEnd += 1;
      }
      pushText(text.slice(pos, runEnd));
      pos = runEnd;
      continue;
    }

    // 4. Strong: **...** (non-empty, not starting with whitespace or '*')
    if (
      ch === '*' &&
      text[pos + 1] === '*' &&
      pos + 2 < text.length &&
      text[pos + 2] !== '*' &&
      !/\s/.test(text[pos + 2])
    ) {
      let searchFrom = pos + 2;
      let matchedEnd = -1;
      while (searchFrom < text.length) {
        const idx = text.indexOf('**', searchFrom);
        if (idx === -1) break;
        // Do not close inside a 3+ asterisk run like `***`
        const prevChar = text[idx - 1];
        const nextChar = text[idx + 2];
        if (prevChar !== '*' && nextChar !== '*' && !/\s/.test(prevChar)) {
          matchedEnd = idx;
          break;
        }
        searchFrom = idx + 1;
      }
      if (matchedEnd > pos + 2) {
        tokens.push({ type: 'strong', value: text.slice(pos + 2, matchedEnd) });
        pos = matchedEnd + 2;
        continue;
      }
    }

    // 5. Emphasis: *...* (single asterisk, not adjacent to another '*')
    if (
      ch === '*' &&
      text[pos - 1] !== '*' &&
      text[pos + 1] !== '*' &&
      pos + 1 < text.length &&
      !/\s/.test(text[pos + 1])
    ) {
      let searchFrom = pos + 1;
      let matchedEnd = -1;
      while (searchFrom < text.length) {
        const idx = text.indexOf('*', searchFrom);
        if (idx === -1) break;
        const prevChar = text[idx - 1];
        const nextChar = text[idx + 1];
        if (prevChar !== '*' && nextChar !== '*' && !/\s/.test(prevChar)) {
          matchedEnd = idx;
          break;
        }
        searchFrom = idx + 1;
      }
      if (matchedEnd > pos + 1) {
        tokens.push({ type: 'em', value: text.slice(pos + 1, matchedEnd) });
        pos = matchedEnd + 1;
        continue;
      }
    }

    pushText(ch);
    pos += 1;
  }

  return tokens;
}

function renderInlineNodes(text: string, keyPrefix: string): ReactNode[] {
  const tokens = parseInlineTokens(text);
  return tokens.map((tok, idx) => {
    const key = `${keyPrefix}-${idx}`;
    switch (tok.type) {
      case 'code':
        return (
          <code
            key={key}
            className="font-mono-qc mx-0.5 inline-block rounded px-1.5 py-[1px] text-[11.5px] font-semibold"
            style={{
              background: 'var(--bg-subtle)',
              color: 'var(--ink-primary)',
            }}
          >
            {tok.value}
          </code>
        );
      case 'strong':
        return (
          <strong key={key} className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {tok.value}
          </strong>
        );
      case 'em':
        return (
          <em key={key} className="italic" style={{ color: 'var(--ink-muted)' }}>
            {tok.value}
          </em>
        );
      case 'link':
        return (
          <a
            key={key}
            href={tok.href}
            target="_blank"
            rel="noopener noreferrer"
            className="font-medium underline underline-offset-2 transition-opacity hover:opacity-80"
            style={{ color: 'var(--ink-primary)' }}
          >
            {tok.label}
          </a>
        );
      case 'text':
      default:
        return tok.value;
    }
  });
}

interface MarkdownCardPreviewProps {
  markdown: string;
}

/**
 * Markdown 评测卡所见即所得排版预览组件：
 * 将标准 Markdown（标题、表格、加粗、行内代码、引用块、链接）渲染为易读的富文本卡片，
 * 避免分享弹窗直接暴露原始 Markdown 语法符号。
 */
export function MarkdownCardPreview({ markdown }: MarkdownCardPreviewProps) {
  const blocks = parseMarkdownBlocks(markdown);

  return (
    <div
      className="space-y-3 text-[12.5px] leading-[1.6]"
      style={{ color: 'var(--ink-secondary)' }}
    >
      {blocks.map((block, bIdx) => {
        const key = `md-b-${bIdx}`;
        switch (block.type) {
          case 'heading': {
            const sizeClass =
              block.level === 1
                ? 'text-[16px]'
                : block.level === 2
                  ? 'text-[15px]'
                  : 'text-[14px]';
            return (
              <h4
                key={key}
                className={`m-0 flex flex-wrap items-center gap-y-1 font-bold tracking-[-0.01em] ${sizeClass}`}
                style={{ color: 'var(--ink-primary)' }}
              >
                {renderInlineNodes(block.text, key)}
              </h4>
            );
          }

          case 'table':
            return (
              <div
                key={key}
                className="overflow-x-auto rounded-lg border"
                style={{
                  borderColor: 'var(--border-default)',
                  background: 'var(--bg-paper)',
                }}
              >
                <table className="w-full border-collapse text-[12px]">
                  <thead>
                    <tr
                      className="border-b"
                      style={{
                        borderColor: 'var(--border-default)',
                        background: 'var(--bg-subtle)',
                      }}
                    >
                      {block.headers.map((header, hIdx) => {
                        const align = block.alignments[hIdx] ?? 'left';
                        return (
                          <th
                            key={`${key}-h-${hIdx}`}
                            className="px-3 py-2 text-[11.5px] font-semibold whitespace-nowrap"
                            style={{
                              textAlign: align,
                              color: 'var(--ink-secondary)',
                            }}
                          >
                            {renderInlineNodes(header, `${key}-h-${hIdx}`)}
                          </th>
                        );
                      })}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, rIdx) => (
                      <tr
                        key={`${key}-r-${rIdx}`}
                        style={{
                          borderTop: rIdx > 0 ? '1px solid var(--border-hairline)' : undefined,
                          background: rIdx % 2 === 1 ? 'var(--bg-elevated)' : 'var(--bg-paper)',
                        }}
                      >
                        {block.headers.map((_, cIdx) => {
                          const cell = row[cIdx] ?? '';
                          const align = block.alignments[cIdx] ?? 'left';
                          const isFirstCol = cIdx === 0 && block.headers.length === 2;
                          return (
                            <td
                              key={`${key}-r-${rIdx}-c-${cIdx}`}
                              className={`px-3 py-2 align-top leading-[1.55] ${
                                isFirstCol ? 'w-[1%] whitespace-nowrap' : 'break-words'
                              }`}
                              style={{
                                textAlign: align,
                                color: isFirstCol ? 'var(--ink-primary)' : 'var(--ink-secondary)',
                              }}
                            >
                              {renderInlineNodes(cell, `${key}-r-${rIdx}-c-${cIdx}`)}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );

          case 'blockquote':
            return (
              <blockquote
                key={key}
                className="m-0 space-y-1.5 rounded-r-lg border-l-[3px] py-2.5 pr-3 pl-3.5 text-[12px] leading-[1.6]"
                style={{
                  borderColor: 'var(--border-strong)',
                  background: 'var(--bg-paper)',
                  color: 'var(--ink-secondary)',
                }}
              >
                {block.lines.map((line, lIdx) => (
                  <p key={`${key}-q-${lIdx}`} className="m-0 break-words">
                    {renderInlineNodes(line, `${key}-q-${lIdx}`)}
                  </p>
                ))}
              </blockquote>
            );

          case 'list':
            return (
              <ul key={key} className="m-0 list-disc space-y-1 pl-5">
                {block.items.map((item, lIdx) => (
                  <li key={`${key}-li-${lIdx}`} className="break-words">
                    {renderInlineNodes(item, `${key}-li-${lIdx}`)}
                  </li>
                ))}
              </ul>
            );

          case 'paragraph':
          default:
            return (
              <p key={key} className="m-0 break-words">
                {renderInlineNodes(block.text, key)}
              </p>
            );
        }
      })}
    </div>
  );
}
