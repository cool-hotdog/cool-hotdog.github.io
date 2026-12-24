// 题干、选项、解析里的 Markdown 表格：只认表格，其余原样当文字（公式交给 KaTeX）。不依赖 DOM。

/** 按 | 拆一行。公式里的 |（如 \(P(A|B)\)）和转义的 \| 不算分隔。 */
export function cells(line) {
  const out = [''];
  const parts = line.trim().match(/\\\(.*?\\\)|\\\[.*?\\\]|\\.|\||[^\\|]+|\\/g) || [];
  for (const part of parts) {
    if (part === '|') out.push('');
    else out[out.length - 1] += part === '\\|' ? '|' : part;
  }
  if (parts[0] === '|') out.shift();
  if (parts.length > 1 && parts.at(-1) === '|') out.pop();
  return out.map(c => c.trim());
}

const DELIMITER = /^:?-+:?$/;

/** 切成 [{ type: 'text', text } | { type: 'table', head, align, rows }]。表格 = 表头行 + |---| 分隔行 + 数据行。 */
export function blocks(source) {
  const lines = String(source).split(/\r?\n/);
  const out = [];
  let text = [];
  const flush = () => {
    const joined = text.join('\n').replace(/^\s*\n|\n\s*$/g, '');
    if (joined.trim()) out.push({ type: 'text', text: joined });
    text = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const next = lines[i + 1];
    if (lines[i].includes('|') && next?.includes('|')) {
      const head = cells(lines[i]), rule = cells(next);
      if (rule.length === head.length && rule.every(c => DELIMITER.test(c))) {
        flush();
        const piped = lines[i].trim().startsWith('|');
        const align = rule.map(c => (c.endsWith(':') ? (c.startsWith(':') ? 'center' : 'right') : ''));
        const rows = [];
        for (i += 2; i < lines.length && (piped ? lines[i].trim().startsWith('|') : lines[i].includes('|')); i++) {
          const row = cells(lines[i]);
          rows.push(head.map((_, k) => row[k] ?? ''));
        }
        i--;
        out.push({ type: 'table', head, align, rows });
        continue;
      }
    }
    text.push(lines[i]);
  }
  flush();
  return out;
}
