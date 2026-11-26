/**
 * Helpers that also work on plain-http LAN pages (http://192.168.x.x:8188/studio/), where the
 * browser is not a "secure context" and crypto.randomUUID / navigator.clipboard don't exist.
 */

/** Random hex id; getRandomValues works in insecure contexts, randomUUID does not. */
export function newId(len = 32): string {
  const bytes = crypto.getRandomValues(new Uint8Array(Math.ceil(len / 2)));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('').slice(0, len);
}

export async function copyText(text: string): Promise<void> {
  if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
  // shortcut: execCommand is deprecated but is the only copy path on insecure pages (iOS included)
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;font-size:16px';
  document.body.appendChild(ta);
  ta.select();
  ta.setSelectionRange(0, text.length);
  const ok = document.execCommand('copy');
  ta.remove();
  if (!ok) throw new Error('Copy is blocked by this browser');
}
