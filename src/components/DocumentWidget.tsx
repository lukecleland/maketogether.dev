import DOMPurify from 'dompurify';
import { useLayoutEffect, useRef } from 'react';

const clean = (html: string) => DOMPurify.sanitize(html, {
  ALLOWED_TAGS: ['p','br','div','span','strong','b','em','i','u','s','strike','h1','h2','h3','ul','ol','li','blockquote','pre','code'],
  ALLOWED_ATTR: [], ALLOW_DATA_ATTR: false, ALLOW_ARIA_ATTR: false,
});

export function DocumentWidget({ html, title, change, close, minimize }: {
  html: string; title: string; change: (value: string) => void; close: () => void; minimize: () => void;
}) {
  const editor = useRef<HTMLDivElement>(null);
  const last = useRef('');
  useLayoutEffect(() => {
    if (!editor.current || html === last.current) return;
    last.current = html;
    editor.current.innerHTML = clean(html);
  }, [html]);
  const publish = () => {
    const value = clean(editor.current!.innerHTML);
    if (value !== last.current) { last.current = value; change(value); }
  };
  const format = (action: string, value?: string) => {
    editor.current?.focus();
    document.execCommand(action, false, value);
    publish();
  };
  return <div data-document className="flex h-full flex-col overflow-hidden rounded-xl border border-zinc-700 bg-zinc-900 text-white">
    <div className="flex items-center gap-3 px-3 py-2 text-sm"><span className="text-brand-300">¶</span><strong className="flex-1 truncate">{title}</strong>
      <button aria-label="Minimize document" onClick={minimize}>−</button><button aria-label="Close document" onClick={close}>×</button>
    </div>
    <div role="toolbar" aria-label="Text formatting" className="no-drag flex flex-wrap gap-1 border-t border-zinc-700 p-1">
      {[
        ['Paragraph','¶','formatBlock','p'],['Heading','H1','formatBlock','h1'],['Subheading','H2','formatBlock','h2'],
        ['Bold','𝐁','bold'],['Italic','𝐼','italic'],['Underline','U̲','underline'],['Strikethrough','S̶','strikeThrough'],
        ['Bulleted list','• List','insertUnorderedList'],['Numbered list','1. List','insertOrderedList'],['Quote','❝','formatBlock','blockquote'],
        ['Undo','↶','undo'],['Redo','↷','redo'],
      ].map(([label, glyph, command, arg]) => <button key={label} title={label} aria-label={label}
        onMouseDown={e => e.preventDefault()} onClick={() => format(command, arg)}
        className="min-w-8 rounded px-2 py-1 text-sm hover:bg-zinc-700">{glyph}</button>)}
    </div>
    <div ref={editor} role="textbox" aria-label="Document text" aria-multiline="true" contentEditable suppressContentEditableWarning
      className="no-drag document-page min-h-0 flex-1 select-text overflow-auto overscroll-contain bg-white p-6 leading-relaxed text-zinc-900 outline-none"
      onInput={publish} onKeyDown={e => e.stopPropagation()} onDrop={e => { e.preventDefault(); e.stopPropagation(); }}
      onPaste={e => {
        e.stopPropagation(); e.preventDefault();
        const rich = e.clipboardData.getData('text/html');
        if (rich) format('insertHTML', clean(rich)); else format('insertText', e.clipboardData.getData('text/plain'));
      }} />
  </div>;
}
