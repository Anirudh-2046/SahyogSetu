import React from 'react';

interface MarkdownRendererProps {
  content: string;
}

function unescapeMarkdown(text: string): string {
  return text.replace(/\\([*_#>`~[\]-])/g, '$1');
}

function isSafeHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function renderInline(text: string, keyPrefix: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const tokenRegex = /(\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|\*\*(.+?)\*\*|\*(.+?)\*|`([^`]+)`)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }

    if (match[2] && match[3] && isSafeHttpUrl(match[3])) {
      nodes.push(
        <a
          key={`${keyPrefix}-link-${idx++}`}
          href={match[3]}
          target="_blank"
          rel="noopener noreferrer"
          style={{
            color: 'var(--accent-primary)',
            textDecoration: 'underline',
            fontWeight: 500,
          }}
        >
          {match[2]}
        </a>
      );
    } else if (match[4]) {
      nodes.push(
        <strong key={`${keyPrefix}-b-${idx++}`} style={{ fontWeight: 700 }}>
          {renderInline(match[4], `${keyPrefix}-b-${idx}`)}
        </strong>
      );
    } else if (match[5]) {
      nodes.push(
        <em key={`${keyPrefix}-i-${idx++}`}>{renderInline(match[5], `${keyPrefix}-i-${idx}`)}</em>
      );
    } else if (match[6]) {
      nodes.push(
        <code
          key={`${keyPrefix}-c-${idx++}`}
          style={{
            backgroundColor: 'var(--bg-surface-subtle)',
            padding: '1px 5px',
            borderRadius: '4px',
            fontSize: '0.9em',
            border: '1px solid var(--border-light)',
          }}
        >
          {match[6]}
        </code>
      );
    } else {
      nodes.push(match[0]);
    }

    lastIndex = tokenRegex.lastIndex;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }

  return nodes;
}

export const MarkdownRenderer: React.FC<MarkdownRendererProps> = ({ content }) => {
  const normalized = unescapeMarkdown(content || '').replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const elements: React.ReactNode[] = [];

  let i = 0;
  let blockKey = 0;

  while (i < lines.length) {
    const rawLine = lines[i];
    const line = rawLine.trim();

    if (!line) {
      i++;
      continue;
    }

    // Horizontal divider
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(line)) {
      elements.push(
        <hr
          key={`hr-${blockKey++}`}
          style={{
            border: 'none',
            borderTop: '1px solid var(--border-light)',
            margin: '10px 0',
          }}
        />
      );
      i++;
      continue;
    }

    // Headings
    const headingMatch = line.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const headingText = headingMatch[2];
      const fontSize = level === 1 ? '1.15em' : level === 2 ? '1.08em' : '1.02em';
      elements.push(
        <div
          key={`h-${blockKey++}`}
          style={{
            fontWeight: 700,
            fontSize,
            color: 'var(--text-primary)',
            marginTop: elements.length > 0 ? '10px' : '0px',
            marginBottom: '4px',
            lineHeight: 1.4,
          }}
        >
          {renderInline(headingText, `h-${blockKey}`)}
        </div>
      );
      i++;
      continue;
    }

    // Blockquote
    if (line.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      elements.push(
        <blockquote
          key={`bq-${blockKey++}`}
          style={{
            margin: '6px 0',
            padding: '8px 12px',
            borderLeft: '3px solid var(--accent-primary)',
            backgroundColor: 'var(--bg-surface-subtle)',
            borderRadius: '0 var(--radius-sm) var(--radius-sm) 0',
            color: 'var(--text-secondary)',
          }}
        >
          {renderInline(quoteLines.join(' '), `bq-${blockKey}`)}
        </blockquote>
      );
      continue;
    }

    // Unordered list
    if (/^[-*•]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*•]\s+/, ''));
        i++;
      }
      elements.push(
        <ul key={`ul-${blockKey++}`} style={{ margin: '4px 0', paddingLeft: '20px' }}>
          {items.map((item, idx) => (
            <li key={idx} style={{ marginBottom: '4px', lineHeight: 1.55 }}>
              {renderInline(item, `ul-${blockKey}-${idx}`)}
            </li>
          ))}
        </ul>
      );
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, ''));
        i++;
      }
      elements.push(
        <ol key={`ol-${blockKey++}`} style={{ margin: '4px 0', paddingLeft: '20px' }}>
          {items.map((item, idx) => (
            <li key={idx} style={{ marginBottom: '4px', lineHeight: 1.55 }}>
              {renderInline(item, `ol-${blockKey}-${idx}`)}
            </li>
          ))}
        </ol>
      );
      continue;
    }

    // Paragraph (collect consecutive plain lines)
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !/^(#{1,4}\s+|[-*•]\s+|\d+\.\s+|>\s?|-{3,}$|\*{3,}$)/.test(lines[i].trim())
    ) {
      paraLines.push(lines[i].trim());
      i++;
    }
    elements.push(
      <p key={`p-${blockKey++}`} style={{ margin: '4px 0', lineHeight: 1.65 }}>
        {renderInline(paraLines.join(' '), `p-${blockKey}`)}
      </p>
    );
  }

  return <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>{elements}</div>;
};
