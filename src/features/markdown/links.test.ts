import { describe, it, expect } from 'vitest';
import { classifyLink, isDangerousLocalFile, resolveLocalPath } from './links';

describe('classifyLink', () => {
  it('detects http(s) external links', () => {
    expect(classifyLink('https://example.com')).toEqual({ kind: 'external', url: 'https://example.com' });
    expect(classifyLink('http://example.com')).toEqual({ kind: 'external', url: 'http://example.com' });
  });

  it('detects mailto / tel as external', () => {
    expect(classifyLink('mailto:a@b.com')).toEqual({ kind: 'external', url: 'mailto:a@b.com' });
    expect(classifyLink('tel:+861234')).toEqual({ kind: 'external', url: 'tel:+861234' });
  });

  it('detects same-document anchors', () => {
    expect(classifyLink('#intro')).toEqual({ kind: 'anchor', hash: 'intro' });
  });

  it('detects relative .md links and splits hash', () => {
    expect(classifyLink('./other.md')).toEqual({ kind: 'mdFile', path: './other.md', hash: '' });
    expect(classifyLink('docs/spec.markdown#section')).toEqual({
      kind: 'mdFile', path: 'docs/spec.markdown', hash: 'section',
    });
  });

  it('decodes percent-escaped paths (markdown-it encodes spaces as %20)', () => {
    expect(classifyLink('./some%20file.md')).toEqual({
      kind: 'mdFile', path: './some file.md', hash: '',
    });
  });

  it('falls back to localFile for non-md relative paths', () => {
    expect(classifyLink('./diagram.png')).toEqual({ kind: 'localFile', path: './diagram.png' });
  });

  it('returns unknown for empty href', () => {
    expect(classifyLink('')).toEqual({ kind: 'unknown' });
  });

  it('rejects javascript/data/vbscript schemes', () => {
    expect(classifyLink('javascript:alert(1)')).toEqual({ kind: 'unknown' });
    expect(classifyLink('DATA:text/html,hi')).toEqual({ kind: 'unknown' });
    expect(classifyLink('vbscript:msgbox')).toEqual({ kind: 'unknown' });
  });

  it('classifies file:// URLs for POSIX, Windows drive and hash', () => {
    expect(classifyLink('file:///Users/a/my%20doc.md#sec')).toEqual({
      kind: 'mdFile', path: '/Users/a/my doc.md', hash: 'sec',
    });
    expect(classifyLink('file:///C:/docs/spec.md')).toEqual({
      kind: 'mdFile', path: 'C:/docs/spec.md', hash: '',
    });
    expect(classifyLink('file:///Users/a/pic.png')).toEqual({
      kind: 'localFile', path: '/Users/a/pic.png',
    });
  });

  it('classifies UNC file:// URLs', () => {
    expect(classifyLink('file://server/share/notes.md')).toEqual({
      kind: 'mdFile', path: '\\\\server\\share\\notes.md', hash: '',
    });
  });

  it('decodes hashes at most once and keeps literal percent signs', () => {
    expect(classifyLink('./other.md#100%25')).toEqual({
      kind: 'mdFile', path: './other.md', hash: '100%',
    });
    expect(classifyLink('./other.md#100%')).toEqual({
      kind: 'mdFile', path: './other.md', hash: '100%',
    });
  });
});

describe('resolveLocalPath', () => {
  it('joins relative path against the directory of the base file (Windows sep)', () => {
    expect(resolveLocalPath('C:\\docs\\note.md', './sub/other.md')).toBe('C:\\docs\\sub\\other.md');
  });

  it('handles parent traversal', () => {
    expect(resolveLocalPath('C:\\docs\\a\\note.md', '../b/x.md')).toBe('C:\\docs\\b\\x.md');
  });

  it('keeps absolute Windows path as-is and normalises separators', () => {
    expect(resolveLocalPath('C:\\docs\\note.md', 'D:/elsewhere/x.md')).toBe('D:\\elsewhere\\x.md');
  });

  it('keeps POSIX absolute path with POSIX base', () => {
    expect(resolveLocalPath('/home/user/note.md', '/abs/x.md')).toBe('/abs/x.md');
  });

  it('joins relative with POSIX base', () => {
    expect(resolveLocalPath('/home/user/note.md', './sub/x.md')).toBe('/home/user/sub/x.md');
  });

  it('clamps POSIX root traversal so leading slash is kept', () => {
    expect(resolveLocalPath('/a/note.md', '../../b.md')).toBe('/b.md');
    expect(resolveLocalPath('/note.md', 'b.md')).toBe('/b.md');
  });

  it('clamps Windows drive root traversal', () => {
    expect(resolveLocalPath('C:\\a\\note.md', '../../b.md')).toBe('C:\\b.md');
    expect(resolveLocalPath('C:\\a\\note.md', '../..')).toBe('C:\\');
  });

  it('clamps UNC share root traversal', () => {
    expect(resolveLocalPath('\\\\server\\share\\dir\\note.md', '..\\..\\b.md')).toBe('\\\\server\\share\\b.md');
  });
});

describe('isDangerousLocalFile', () => {
  it('flags executable and script extensions case-insensitively', () => {
    expect(isDangerousLocalFile('./script.sh')).toBe(true);
    expect(isDangerousLocalFile('C:\\tmp\\Run.EXE')).toBe(true);
    expect(isDangerousLocalFile('/tmp/setup.pkg')).toBe(true);
    expect(isDangerousLocalFile('notes.COMMAND')).toBe(true);
    expect(isDangerousLocalFile('./payload.exe.')).toBe(true);
    expect(isDangerousLocalFile('./payload.bat ')).toBe(true);
    expect(classifyLink('  javascript:alert(1)  ')).toEqual({ kind: 'unknown' });
  });

  it('allows ordinary documents', () => {
    expect(isDangerousLocalFile('./spec.pdf')).toBe(false);
    expect(isDangerousLocalFile('/Users/a/pic.png')).toBe(false);
    expect(isDangerousLocalFile('C:\\docs\\note.md')).toBe(false);
  });
});
