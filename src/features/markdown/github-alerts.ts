import type MarkdownIt from 'markdown-it';

/**
 * 提示块支持，同时兼容 GitHub Alerts 与 Obsidian Callout。
 *
 *   > [!NOTE]
 *   > 普通 GitHub Alert
 *
 *   > [!note] 自定义标题
 *   > Obsidian 风格：类型不区分大小写，标题写在类型后面
 *
 *   > [!warning]- 默认折叠
 *   > 减号 = 初始折叠，加号 = 初始展开
 *
 * 在 core 阶段把 blockquote 改写成带 class 的容器，图标由 CSS ::before 提供。
 */

/** 已支持的类型 → class 后缀。未登记的类型不当作提示块，避免误吞普通引用。 */
const ALERT_TYPES: Record<string, string> = {
  NOTE: 'note',
  TIP: 'tip',
  IMPORTANT: 'important',
  WARNING: 'warning',
  CAUTION: 'caution',
};

// [!TYPE] 后可跟 +/- 折叠标记，再后是同一行的自定义标题。
// 注意不能加 `$`：inline 内容是整段多行文本，只需匹配第一行。
const ALERT_RE = /^\[!([a-zA-Z]+)\]([+-]?)[ \t]*([^\n]*)/;

function defaultTitle(alertType: string): string {
  return alertType.charAt(0) + alertType.slice(1).toLowerCase();
}

export function setupGitHubAlerts(md: MarkdownIt): void {
  // 折叠标题渲染成 <summary>，展开标题渲染成 <p>；标题里的行内 Markdown 正常生效
  md.renderer.rules.github_alert_title = (tokens, idx, options, env) => {
    const token = tokens[idx];
    const tag = token.tag || 'p';
    const inner = token.children?.length
      ? md.renderer.renderInline(token.children, options, env)
      : md.utils.escapeHtml(token.content);
    return `<${tag} class="github-alert-title">${inner}</${tag}>\n`;
  };

  md.core.ruler.push('github-alerts', (state) => {
    const tokens = state.tokens;

    for (let i = 0; i < tokens.length; i++) {
      if (tokens[i].type !== 'blockquote_open') continue;

      // 找到配对的 blockquote_close
      let closeIdx = -1;
      let depth = 1;
      for (let j = i + 1; j < tokens.length; j++) {
        if (tokens[j].type === 'blockquote_open') depth++;
        if (tokens[j].type === 'blockquote_close') {
          depth--;
          if (depth === 0) { closeIdx = j; break; }
        }
      }
      if (closeIdx === -1) continue;

      // blockquote 内的第一个 inline 承载 [!TYPE] 标记
      let inlineIdx = -1;
      for (let j = i + 1; j < closeIdx; j++) {
        if (tokens[j].type === 'inline') {
          inlineIdx = j;
          break;
        }
      }
      if (inlineIdx === -1) continue;
      const inlineToken = tokens[inlineIdx];
      const match = ALERT_RE.exec(inlineToken.content);
      if (!match) continue;

      const [, rawType, foldMark, customTitle] = match;
      const key = rawType.toUpperCase();
      const kind = ALERT_TYPES[key];
      if (!kind) continue;

      const title = customTitle.trim();

      // 折叠语法用 <details>/<summary>，展开语法保持原来的 <div>/<p>
      const collapsed = foldMark !== '';
      const wrapperTag = collapsed ? 'details' : 'div';

      tokens[i].type = 'github_alert_open';
      tokens[i].tag = wrapperTag;
      tokens[i].attrSet('class', `github-alert github-alert-${kind}`);
      tokens[i].meta = { alertType: key };
      if (collapsed && foldMark === '+') tokens[i].attrSet('open', '');

      tokens[closeIdx].type = 'github_alert_close';
      tokens[closeIdx].tag = wrapperTag;

      // 把 inline 拆成「标记行」和「剩余正文」。
      // `> [!NOTE]\n> body` 会被解析成同一个 inline（内容含换行），
      // 而渲染走 children，所以要用正文重新解析，不能在 children 上做局部替换：
      // 自定义标题里可能有 **粗体** / `代码`，逐节点剥会漏。
      const bodyContent = inlineToken.content.slice(match[0].length).replace(/^\n/, '');
      inlineToken.content = bodyContent;
      inlineToken.children = bodyContent.trim()
        ? md.parseInline(bodyContent, state.env)[0]?.children ?? []
        : [];

      // 标题行：自定义标题保留行内 Markdown 格式，否则用类型名
      const titleToken = new state.Token('github_alert_title', collapsed ? 'summary' : 'p', 0);
      titleToken.attrSet('class', 'github-alert-title');
      titleToken.content = title || defaultTitle(key);
      titleToken.children = title
        ? md.parseInline(title, state.env)[0]?.children ?? []
        : [{ type: 'text', content: defaultTitle(key) } as never];

      // 标题必须和正文并列，不能嵌在 <p> 里。
      const paraOpenIdx = inlineIdx - 1;
      const paraCloseIdx = inlineIdx + 1;
      if (
        tokens[paraOpenIdx]?.type === 'paragraph_open'
        && tokens[paraCloseIdx]?.type === 'paragraph_close'
      ) {
        if (inlineToken.content.trim() !== '') {
          // 标题插在段落之前，段落照旧包裹剩余正文
          tokens.splice(paraOpenIdx, 0, titleToken);
        } else {
          // 标记独占：整个空段落由标题替换
          tokens.splice(paraOpenIdx, 3, titleToken);
        }
      } else {
        tokens.splice(inlineIdx, 0, titleToken);
      }
    }
  });
}
