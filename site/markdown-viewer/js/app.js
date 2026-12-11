(() => {
  'use strict';

  const STORAGE_KEYS = {
    content: 'markdown-viewer:content',
    split: 'markdown-viewer:split',
    mode: 'markdown-viewer:mode',
    sync: 'markdown-viewer:sync'
  };

  const MIN_SPLIT = 15;
  const MAX_SPLIT = 85;
  const DEFAULT_SPLIT = 50;

  const SAMPLE_MARKDOWN = `# Architecture Decision Record: Event-Driven Order Flow

Use this **Markdown Viewer** to write, paste, or review notes side by side. Drag the vertical divider to resize the panels, or collapse either side for full-width editing or reading.

---

## Core Highlights

- **Live read-only preview** updates immediately as you type or paste
- **Draggable split screen** — double-click the divider to reset to 50 / 50
- **Collapse & expand** — switch between *Editor*, *Split*, and *Preview* modes
- **Self-contained** — pure HTML, CSS, and JavaScript with browser autosave

### Checklist

- [x] Paste or edit Markdown in the left panel
- [x] Drag the center divider to adjust panel widths
- [x] Try \`Alt+1\` (Editor), \`Alt+2\` (Split), and \`Alt+3\` (Preview)
- [ ] Export your notes with **Download .md** or **Copy HTML**

---

## Service Trade-offs

| Pattern | Consistency | Coupling | Best Fit |
| :--- | :---: | :---: | :--- |
| Synchronous REST | Strong | Tight | Simple request / response |
| Transactional Outbox | Eventual | Loose | Reliable domain events |
| Saga Orchestration | Eventual | Managed | Multi-service workflows |

> **Tip:** You can also drag and drop any \`.md\` or \`.txt\` file directly into the editor panel on the left.

### Sample Snippet

\`\`\`json
{
  "eventType": "OrderSubmitted",
  "orderId": "ord-94821",
  "items": [
    { "sku": "fiber-1gbps", "action": "add" },
    { "sku": "wifi-mesh", "action": "add" }
  ]
}
\`\`\`

Learn more about [Design Principles](../index.html) or inspect a product order in the [Order Tree](../product-order-tree/).
`;

  const workspace = document.getElementById('workspace');
  const mdInput = document.getElementById('mdInput');
  const mdPreview = document.getElementById('mdPreview');
  const previewScroll = document.getElementById('previewScroll');
  const splitter = document.getElementById('splitter');
  const metaEl = document.getElementById('meta');
  const toastEl = document.getElementById('toast');
  const fileInput = document.getElementById('fileInput');
  const chkSyncScroll = document.getElementById('chkSyncScroll');

  const btnModeEditor = document.getElementById('btnModeEditor');
  const btnModeSplit = document.getElementById('btnModeSplit');
  const btnModePreview = document.getElementById('btnModePreview');
  const btnExpandEditor = document.getElementById('btnExpandEditor');
  const btnHideEditor = document.getElementById('btnHideEditor');
  const btnExpandPreview = document.getElementById('btnExpandPreview');
  const btnHidePreview = document.getElementById('btnHidePreview');
  const btnShowEditor = document.getElementById('btnShowEditor');
  const btnShowPreview = document.getElementById('btnShowPreview');

  const btnSample = document.getElementById('btnSample');
  const btnCopyMd = document.getElementById('btnCopyMd');
  const btnCopyHtml = document.getElementById('btnCopyHtml');
  const btnDownload = document.getElementById('btnDownload');
  const btnClear = document.getElementById('btnClear');

  let currentMode = 'split';
  let splitPercent = DEFAULT_SPLIT;
  let toastTimer = null;
  let syncingSource = null;
  let syncResetTimer = null;

  /* ---------------- Utilities ---------------- */

  function escapeHtml(str) {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function sanitizeUrl(rawUrl) {
    const url = rawUrl.trim();
    if (!url) return '';
    if (url.startsWith('#') || url.startsWith('/') || url.startsWith('./') || url.startsWith('../')) {
      return url;
    }
    if (/^(https?:|mailto:)/i.test(url)) {
      return url;
    }
    if (/^data:image\/(png|jpe?g|gif|webp|svg\+xml);base64,/i.test(url)) {
      return url;
    }
    if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) {
      return url;
    }
    return '';
  }

  function slugify(text) {
    return text
      .toLowerCase()
      .replace(/<[^>]+>/g, '')
      .replace(/[^\w\s-]/g, '')
      .trim()
      .replace(/\s+/g, '-') || 'section';
  }

  function showToast(message) {
    toastEl.textContent = message;
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.hidden = true;
    }, 2000);
  }

  function saveStorage(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch (_) {
      // Ignore storage quota or private mode errors
    }
  }

  function readStorage(key) {
    try {
      return localStorage.getItem(key);
    } catch (_) {
      return null;
    }
  }

  /* ---------------- Markdown Parser ---------------- */

  function parseInline(raw) {
    const placeholders = [];
    const hold = (html) => {
      const idx = placeholders.length;
      placeholders.push(html);
      return `\u0000${idx}\u0000`;
    };

    // 1. Inline code spans (supports single or multi-backticks)
    let text = raw.replace(/(`+)([\s\S]*?)\1/g, (_, _ticks, code) => {
      let cleaned = code;
      if (cleaned.length >= 2 && cleaned.startsWith(' ') && cleaned.endsWith(' ') && /[^ ]/.test(cleaned)) {
        cleaned = cleaned.slice(1, -1);
      }
      return hold(`<code>${escapeHtml(cleaned)}</code>`);
    });

    // 2. Escape remaining raw HTML
    text = escapeHtml(text);

    // 3. Backslash escapes for common markdown punctuation
    text = text.replace(/\\([\\`*_{}[\]()#+\-.!|>~])/g, (_, ch) => hold(ch));

    // 4. Images: ![alt](url "title")
    text = text.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;((?:(?!&quot;).)*)&quot;)?\)/g, (_, alt, url, title) => {
      const safe = sanitizeUrl(url);
      if (!safe) return escapeHtml(alt);
      const titleAttr = title ? ` title="${title}"` : '';
      return hold(`<img src="${safe}" alt="${alt}"${titleAttr}>`);
    });

    // 5. Links: [label](url "title")
    text = text.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+&quot;((?:(?!&quot;).)*)&quot;)?\)/g, (_, label, url, title) => {
      const safe = sanitizeUrl(url);
      if (!safe) return label;
      const isExternal = /^https?:/i.test(safe);
      const targetAttr = isExternal ? ' target="_blank" rel="noopener noreferrer"' : '';
      const titleAttr = title ? ` title="${title}"` : '';
      return hold(`<a href="${safe}"${titleAttr}${targetAttr}>${parseInlineInner(label)}</a>`);
    });

    // 6. Autolinks: <https://...> or <mailto:...>
    text = text.replace(/&lt;((?:https?:\/\/|mailto:)[^\s&gt;]+)&gt;/gi, (_, url) => {
      const safe = sanitizeUrl(url);
      if (!safe) return `&lt;${url}&gt;`;
      const isExternal = /^https?:/i.test(safe);
      const targetAttr = isExternal ? ' target="_blank" rel="noopener noreferrer"' : '';
      const display = url.replace(/^mailto:/i, '');
      return hold(`<a href="${safe}"${targetAttr}>${display}</a>`);
    });

    // 7. Bare URLs (held before emphasis so underscores in URLs stay intact)
    text = text.replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, (_, prefix, url) => {
      let cleanUrl = url;
      let trailing = '';
      while (/[.,;:!?]$/.test(cleanUrl)) {
        trailing = cleanUrl.slice(-1) + trailing;
        cleanUrl = cleanUrl.slice(0, -1);
      }
      const safe = sanitizeUrl(cleanUrl);
      if (!safe) return `${prefix}${url}`;
      return `${prefix}${hold(`<a href="${safe}" target="_blank" rel="noopener noreferrer">${cleanUrl}</a>`)}${trailing}`;
    });

    // 8. Inline formatting
    text = parseInlineInner(text);

    // 9. Restore placeholders
    text = text.replace(/\u0000(\d+)\u0000/g, (_, idx) => placeholders[Number(idx)] || '');

    return text;
  }

  function parseInlineInner(text) {
    return text
      .replace(/\*\*\*([^*]+)\*\*\*/g, '<strong><em>$1</em></strong>')
      .replace(/___([^_]+)___/g, '<strong><em>$1</em></strong>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/__([^_]+)__/g, '<strong>$1</strong>')
      .replace(/~~([^~]+)~~/g, '<del>$1</del>')
      .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>')
      .replace(/(^|[^_\w])_([^_\n]+)_(?!_|\w)/g, '$1<em>$2</em>');
  }

  function splitTableRow(line) {
    let trimmed = line.trim();
    if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
    if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
    return trimmed.split('|').map((cell) => cell.trim());
  }

  function isTableSeparator(line) {
    if (!line || !line.includes('-')) return false;
    const cells = splitTableRow(line);
    return cells.length > 0 && cells.every((c) => /^:?-{3,}:?$/.test(c));
  }

  function parseTableAlignments(line) {
    return splitTableRow(line).map((c) => {
      const left = c.startsWith(':');
      const right = c.endsWith(':');
      if (left && right) return 'center';
      if (right) return 'right';
      return 'left';
    });
  }

  function isHorizontalRule(line) {
    return /^\s*(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/.test(line);
  }

  function isListLine(line) {
    return /^(\s*)([-*+]|\d+\.)\s+(.*)$/.exec(line);
  }

  function parseBlocks(markdown, usedSlugs) {
    const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
    const html = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];

      // Blank line
      if (/^\s*$/.test(line)) {
        i++;
        continue;
      }

      // Fenced code block (``` or ~~~)
      const fenceMatch = /^\s*(`{3,}|~{3,})\s*([^\s`~]*)\s*$/.exec(line);
      if (fenceMatch) {
        const fenceChar = fenceMatch[1][0];
        const fenceLen = fenceMatch[1].length;
        const lang = fenceMatch[2] || '';
        const codeLines = [];
        i++;
        while (i < lines.length) {
          const closeMatch = new RegExp(`^\\s*${fenceChar}{${fenceLen},}\\s*$`);
          if (closeMatch.test(lines[i])) {
            i++;
            break;
          }
          codeLines.push(lines[i]);
          i++;
        }
        const escapedCode = escapeHtml(codeLines.join('\n'));
        const langLabel = lang ? escapeHtml(lang) : 'text';
        html.push(
          `<div class="code-block">` +
            `<div class="code-head"><span>${langLabel}</span><button type="button" class="code-copy">Copy</button></div>` +
            `<pre><code>${escapedCode}</code></pre>` +
          `</div>`
        );
        continue;
      }

      // ATX Heading (# to ######)
      const atxMatch = /^\s*(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
      if (atxMatch) {
        const level = atxMatch[1].length;
        const content = parseInline(atxMatch[2]);
        const baseSlug = slugify(atxMatch[2]);
        const count = usedSlugs.get(baseSlug) || 0;
        usedSlugs.set(baseSlug, count + 1);
        const slug = count ? `${baseSlug}-${count}` : baseSlug;
        html.push(`<h${level} id="${slug}">${content}</h${level}>`);
        i++;
        continue;
      }

      // Horizontal rule
      if (isHorizontalRule(line)) {
        html.push('<hr>');
        i++;
        continue;
      }

      // Setext Heading (=== or --- on next line)
      if (i + 1 < lines.length && /^\s*(=+|-+)\s*$/.test(lines[i + 1]) && !isListLine(line) && !/^\s*>/.test(line)) {
        const level = lines[i + 1].trim().startsWith('=') ? 1 : 2;
        const content = parseInline(line.trim());
        const baseSlug = slugify(line.trim());
        const count = usedSlugs.get(baseSlug) || 0;
        usedSlugs.set(baseSlug, count + 1);
        const slug = count ? `${baseSlug}-${count}` : baseSlug;
        html.push(`<h${level} id="${slug}">${content}</h${level}>`);
        i += 2;
        continue;
      }

      // Blockquote
      if (/^\s*>\s?/.test(line)) {
        const quoteLines = [];
        while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
          quoteLines.push(lines[i].replace(/^\s*>\s?/, ''));
          i++;
        }
        html.push(`<blockquote>${parseBlocks(quoteLines.join('\n'), usedSlugs)}</blockquote>`);
        continue;
      }

      // GFM Table
      if (line.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
        const headers = splitTableRow(line);
        const aligns = parseTableAlignments(lines[i + 1]);
        i += 2;
        const bodyRows = [];
        while (i < lines.length && lines[i].includes('|') && !/^\s*$/.test(lines[i])) {
          bodyRows.push(splitTableRow(lines[i]));
          i++;
        }
        const ths = headers
          .map((cell, idx) => {
            const align = aligns[idx] || 'left';
            return `<th style="text-align:${align}">${parseInline(cell)}</th>`;
          })
          .join('');
        const trs = bodyRows
          .map((row) => {
            const tds = headers
              .map((_, idx) => {
                const align = aligns[idx] || 'left';
                const val = row[idx] !== undefined ? row[idx] : '';
                return `<td style="text-align:${align}">${parseInline(val)}</td>`;
              })
              .join('');
            return `<tr>${tds}</tr>`;
          })
          .join('');
        html.push(
          `<div class="table-wrap"><table><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table></div>`
        );
        continue;
      }

      // Lists (unordered, ordered, nested, task lists)
      if (isListLine(line)) {
        const listResult = parseList(lines, i);
        html.push(listResult.html);
        i = listResult.nextIndex;
        continue;
      }

      // Paragraph
      const paraLines = [];
      while (i < lines.length) {
        const cur = lines[i];
        if (/^\s*$/.test(cur)) break;
        if (/^\s*(`{3,}|~{3,})/.test(cur)) break;
        if (/^\s*#{1,6}\s+/.test(cur)) break;
        if (isHorizontalRule(cur)) break;
        if (/^\s*>\s?/.test(cur)) break;
        if (isListLine(cur)) break;
        if (cur.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) break;
        paraLines.push(cur);
        i++;
      }
      const joined = paraLines
        .map((l, idx) => {
          if (idx < paraLines.length - 1 && (l.endsWith('  ') || l.endsWith('\\'))) {
            return parseInline(l.replace(/(?:  |\\)$/, '')) + '<br>';
          }
          return parseInline(l.trim());
        })
        .join('\n');
      html.push(`<p>${joined}</p>`);
    }

    return html.join('\n');
  }

  function parseList(lines, startIndex) {
    const firstMatch = isListLine(lines[startIndex]);
    const baseIndent = firstMatch[1].length;
    const isOrdered = /\d+\./.test(firstMatch[2]);
    const tag = isOrdered ? 'ol' : 'ul';
    const items = [];
    let hasTask = false;
    let i = startIndex;

    while (i < lines.length) {
      const line = lines[i];
      if (/^\s*$/.test(line)) {
        // Check if next non-blank line continues the same list
        let look = i + 1;
        while (look < lines.length && /^\s*$/.test(lines[look])) look++;
        const nextMatch = look < lines.length ? isListLine(lines[look]) : null;
        if (nextMatch && nextMatch[1].length >= baseIndent) {
          i = look;
          continue;
        }
        break;
      }

      const match = isListLine(line);
      if (!match) break;

      const indent = match[1].length;
      const itemOrdered = /\d+\./.test(match[2]);

      if (indent < baseIndent) break;

      if (indent > baseIndent && items.length > 0) {
        const nested = parseList(lines, i);
        items[items.length - 1].nested.push(nested.html);
        i = nested.nextIndex;
        continue;
      }

      if (indent === baseIndent && itemOrdered !== isOrdered) break;

      let content = match[3];
      let taskState = null;
      if (!isOrdered) {
        const taskMatch = /^\[( |x|X)\]\s+(.*)$/.exec(content);
        if (taskMatch) {
          hasTask = true;
          taskState = taskMatch[1].toLowerCase() === 'x';
          content = taskMatch[2];
        }
      }

      items.push({ content, taskState, nested: [] });
      i++;
    }

    const listClass = hasTask ? ' class="task-list"' : '';
    const inner = items
      .map((item) => {
        const nestedHtml = item.nested.join('\n');
        if (item.taskState !== null) {
          const checked = item.taskState ? ' checked' : '';
          return `<li class="task-item"><input type="checkbox" disabled${checked}><span>${parseInline(item.content)}${nestedHtml}</span></li>`;
        }
        return `<li>${parseInline(item.content)}${nestedHtml}</li>`;
      })
      .join('\n');

    return {
      html: `<${tag}${listClass}>${inner}</${tag}>`,
      nextIndex: i
    };
  }

  function renderMarkdown(source) {
    if (!source.trim()) {
      return '<div class="preview-empty">Start typing or paste Markdown on the left to see the rendered preview.</div>';
    }
    return parseBlocks(source, new Map());
  }

  /* ---------------- Rendering & Stats ---------------- */

  function updateStats(text) {
    const trimmed = text.trim();
    const words = trimmed ? trimmed.split(/\s+/).length : 0;
    const lines = text ? text.split(/\r\n|\r|\n/).length : 0;
    const chars = text.length;
    const readMins = words ? Math.max(1, Math.round(words / 200)) : 0;
    const readText = readMins ? ` · ~${readMins} min read` : '';
    metaEl.textContent = `${words} word${words === 1 ? '' : 's'} · ${lines} line${lines === 1 ? '' : 's'} · ${chars} chars${readText}`;
  }

  function updatePreview() {
    const text = mdInput.value;
    mdPreview.innerHTML = renderMarkdown(text);
    updateStats(text);
    saveStorage(STORAGE_KEYS.content, text);
  }

  /* ---------------- Layout Mode & Resizing ---------------- */

  function setSplit(percent) {
    const clamped = Math.min(MAX_SPLIT, Math.max(MIN_SPLIT, Math.round(percent * 10) / 10));
    splitPercent = clamped;
    workspace.style.setProperty('--split', `${clamped}%`);
    splitter.setAttribute('aria-valuenow', String(Math.round(clamped)));
    saveStorage(STORAGE_KEYS.split, String(clamped));
  }

  function setMode(mode) {
    if (!['editor', 'split', 'preview'].includes(mode)) return;
    currentMode = mode;
    workspace.dataset.mode = mode;

    btnModeEditor.setAttribute('aria-pressed', String(mode === 'editor'));
    btnModeSplit.setAttribute('aria-pressed', String(mode === 'split'));
    btnModePreview.setAttribute('aria-pressed', String(mode === 'preview'));

    btnShowEditor.hidden = mode !== 'preview';
    btnShowPreview.hidden = mode !== 'editor';

    const editorExpanded = mode === 'editor';
    btnExpandEditor.textContent = editorExpanded ? 'Split ◫' : 'Expand ⤢';
    btnExpandEditor.setAttribute('aria-pressed', String(editorExpanded));
    btnExpandEditor.title = editorExpanded ? 'Return to split screen' : 'Expand editor to full width';

    const previewExpanded = mode === 'preview';
    btnExpandPreview.textContent = previewExpanded ? 'Split ◫' : 'Expand ⤢';
    btnExpandPreview.setAttribute('aria-pressed', String(previewExpanded));
    btnExpandPreview.title = previewExpanded ? 'Return to split screen' : 'Expand preview to full width';

    saveStorage(STORAGE_KEYS.mode, mode);
  }

  function isVerticalLayout() {
    return window.matchMedia('(max-width: 768px)').matches;
  }

  function updateSplitterOrientation() {
    splitter.setAttribute('aria-orientation', isVerticalLayout() ? 'horizontal' : 'vertical');
  }

  let isDragging = false;

  function onPointerDown(e) {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    isDragging = true;
    splitter.classList.add('dragging');
    document.body.classList.add('is-resizing');
    splitter.setPointerCapture(e.pointerId);
    e.preventDefault();
  }

  function onPointerMove(e) {
    if (!isDragging) return;
    const rect = workspace.getBoundingClientRect();
    if (isVerticalLayout()) {
      if (rect.height <= 0) return;
      const pct = ((e.clientY - rect.top) / rect.height) * 100;
      setSplit(pct);
    } else {
      if (rect.width <= 0) return;
      const pct = ((e.clientX - rect.left) / rect.width) * 100;
      setSplit(pct);
    }
  }

  function onPointerUp(e) {
    if (!isDragging) return;
    isDragging = false;
    splitter.classList.remove('dragging');
    document.body.classList.remove('is-resizing');
    if (splitter.hasPointerCapture(e.pointerId)) {
      splitter.releasePointerCapture(e.pointerId);
    }
  }

  splitter.addEventListener('pointerdown', onPointerDown);
  splitter.addEventListener('pointermove', onPointerMove);
  splitter.addEventListener('pointerup', onPointerUp);
  splitter.addEventListener('pointercancel', onPointerUp);

  splitter.addEventListener('dblclick', () => {
    setSplit(DEFAULT_SPLIT);
    showToast('Panels reset to 50 / 50');
  });

  splitter.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 5 : 2;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      e.preventDefault();
      setSplit(splitPercent - step);
    } else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      e.preventDefault();
      setSplit(splitPercent + step);
    } else if (e.key === 'Home') {
      e.preventDefault();
      setSplit(MIN_SPLIT);
    } else if (e.key === 'End') {
      e.preventDefault();
      setSplit(MAX_SPLIT);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      setSplit(DEFAULT_SPLIT);
    }
  });

  window.addEventListener('resize', updateSplitterOrientation);

  /* ---------------- Synchronized Scroll ---------------- */

  function syncScroll(fromEl, toEl, sourceName) {
    if (!chkSyncScroll.checked || currentMode !== 'split') return;
    if (syncingSource && syncingSource !== sourceName) return;

    const fromMax = fromEl.scrollHeight - fromEl.clientHeight;
    const toMax = toEl.scrollHeight - toEl.clientHeight;
    if (fromMax <= 0 || toMax <= 0) return;

    syncingSource = sourceName;
    const ratio = fromEl.scrollTop / fromMax;
    toEl.scrollTop = ratio * toMax;

    clearTimeout(syncResetTimer);
    syncResetTimer = setTimeout(() => {
      syncingSource = null;
    }, 60);
  }

  mdInput.addEventListener('scroll', () => syncScroll(mdInput, previewScroll, 'editor'));
  previewScroll.addEventListener('scroll', () => syncScroll(previewScroll, mdInput, 'preview'));

  chkSyncScroll.addEventListener('change', () => {
    saveStorage(STORAGE_KEYS.sync, chkSyncScroll.checked ? '1' : '0');
  });

  /* ---------------- Editor Ergonomics ---------------- */

  mdInput.addEventListener('input', updatePreview);

  mdInput.addEventListener('keydown', (e) => {
    if (e.key === 'Tab') {
      e.preventDefault();
      const start = mdInput.selectionStart;
      const end = mdInput.selectionEnd;
      const value = mdInput.value;

      if (!e.shiftKey) {
        mdInput.value = value.slice(0, start) + '  ' + value.slice(end);
        mdInput.selectionStart = mdInput.selectionEnd = start + 2;
      } else {
        const lineStart = value.lastIndexOf('\n', start - 1) + 1;
        if (value.slice(lineStart, lineStart + 2) === '  ') {
          mdInput.value = value.slice(0, lineStart) + value.slice(lineStart + 2);
          mdInput.selectionStart = Math.max(lineStart, start - 2);
          mdInput.selectionEnd = Math.max(lineStart, end - 2);
        }
      }
      updatePreview();
    }
  });

  // Drag & drop .md / .txt file onto editor
  mdInput.addEventListener('dragover', (e) => {
    e.preventDefault();
    mdInput.classList.add('drag-over');
  });

  mdInput.addEventListener('dragleave', () => {
    mdInput.classList.remove('drag-over');
  });

  mdInput.addEventListener('drop', (e) => {
    const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    mdInput.classList.remove('drag-over');
    if (!file) return;
    e.preventDefault();
    loadFile(file);
  });

  /* ---------------- Buttons & Actions ---------------- */

  btnModeEditor.addEventListener('click', () => setMode('editor'));
  btnModeSplit.addEventListener('click', () => setMode('split'));
  btnModePreview.addEventListener('click', () => setMode('preview'));

  btnExpandEditor.addEventListener('click', () => {
    setMode(currentMode === 'editor' ? 'split' : 'editor');
  });

  btnHideEditor.addEventListener('click', () => setMode('preview'));

  btnExpandPreview.addEventListener('click', () => {
    setMode(currentMode === 'preview' ? 'split' : 'preview');
  });

  btnHidePreview.addEventListener('click', () => setMode('editor'));

  btnShowEditor.addEventListener('click', () => setMode('split'));
  btnShowPreview.addEventListener('click', () => setMode('split'));

  btnSample.addEventListener('click', () => {
    mdInput.value = SAMPLE_MARKDOWN;
    updatePreview();
    showToast('Sample Markdown loaded');
  });

  function loadFile(file) {
    const reader = new FileReader();
    reader.onload = () => {
      mdInput.value = String(reader.result || '');
      updatePreview();
      showToast(`Loaded ${file.name}`);
    };
    reader.onerror = () => showToast('Could not read file');
    reader.readAsText(file);
  }

  fileInput.addEventListener('change', () => {
    const file = fileInput.files && fileInput.files[0];
    if (file) loadFile(file);
    fileInput.value = '';
  });

  async function copyText(text, successMsg) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const tmp = document.createElement('textarea');
        tmp.value = text;
        tmp.style.position = 'fixed';
        tmp.style.opacity = '0';
        document.body.appendChild(tmp);
        tmp.select();
        document.execCommand('copy');
        document.body.removeChild(tmp);
      }
      showToast(successMsg);
    } catch (_) {
      showToast('Copy failed');
    }
  }

  btnCopyMd.addEventListener('click', () => {
    copyText(mdInput.value, 'Markdown copied');
  });

  btnCopyHtml.addEventListener('click', () => {
    const html = renderMarkdown(mdInput.value);
    copyText(html, 'Rendered HTML copied');
  });

  btnDownload.addEventListener('click', () => {
    const blob = new Blob([mdInput.value], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'document.md';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast('Downloaded document.md');
  });

  btnClear.addEventListener('click', () => {
    if (!mdInput.value) return;
    mdInput.value = '';
    updatePreview();
    mdInput.focus();
    showToast('Editor cleared');
  });

  // Delegated copy button for fenced code blocks + smooth anchor navigation inside preview
  mdPreview.addEventListener('click', (e) => {
    const copyBtn = e.target.closest('.code-copy');
    if (copyBtn) {
      const codeEl = copyBtn.closest('.code-block')?.querySelector('pre code');
      if (codeEl) {
        copyText(codeEl.textContent || '', 'Code copied');
      }
      return;
    }

    const link = e.target.closest('a[href^="#"]');
    if (link) {
      const id = link.getAttribute('href').slice(1);
      const target = mdPreview.querySelector(`#${CSS.escape(id)}`);
      if (target) {
        e.preventDefault();
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }
  });

  // Keyboard shortcuts: Alt+1 Editor, Alt+2 Split, Alt+3 Preview
  document.addEventListener('keydown', (e) => {
    if (e.altKey && !e.ctrlKey && !e.metaKey) {
      if (e.key === '1') {
        e.preventDefault();
        setMode('editor');
      } else if (e.key === '2') {
        e.preventDefault();
        setMode('split');
      } else if (e.key === '3') {
        e.preventDefault();
        setMode('preview');
      }
    }
  });

  /* ---------------- Initialization ---------------- */

  function init() {
    updateSplitterOrientation();

    const savedSplit = parseFloat(readStorage(STORAGE_KEYS.split));
    setSplit(Number.isFinite(savedSplit) ? savedSplit : DEFAULT_SPLIT);

    const savedMode = readStorage(STORAGE_KEYS.mode);
    setMode(savedMode && ['editor', 'split', 'preview'].includes(savedMode) ? savedMode : 'split');

    const savedSync = readStorage(STORAGE_KEYS.sync);
    if (savedSync !== null) {
      chkSyncScroll.checked = savedSync === '1';
    }

    const savedContent = readStorage(STORAGE_KEYS.content);
    mdInput.value = savedContent !== null ? savedContent : SAMPLE_MARKDOWN;
    updatePreview();
  }

  init();
})();
