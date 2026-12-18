const BODY_STYLE = `
html,body{margin:0;padding:0}
body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;font-size:14px;line-height:1.55;color:#333;padding:12px 18px 20px;overflow-wrap:anywhere;overflow-x:auto}
p,.MsoNormal{margin:0 0 10px}
p.MsoNormal,div.MsoNormal{line-height:1.55}
div{margin:0}
a{color:#2563eb;text-decoration:none}
a:hover{text-decoration:underline}
blockquote{border-left:3px solid #d0d5dd;padding:4px 0 4px 12px;color:#667085;margin:10px 0}
table{border-collapse:collapse;max-width:100%}
td,th{padding:2px 4px}
img{max-width:100%!important;height:auto}
pre{background:#f5f5f5;padding:8px 12px;border-radius:4px;font-size:12px;white-space:pre-wrap}
.mail-image-omitted{margin:0 0 8px;padding:4px 8px;border:1px dashed #d0d5dd;border-radius:4px;color:#667085;font-size:12px}
`;

const ZOOM_SCRIPT = `<script>var z=1;document.addEventListener('wheel',function(e){if(e.ctrlKey){e.preventDefault();z*=e.deltaY<0?1.1:0.9;z=Math.min(3,Math.max(0.3,z));document.body.style.zoom=z}},{passive:false})<\/script>`;

/** Collapse plain-text blank-line runs so mail bodies do not render as giant gaps. */
export function normalizeMailBodyHtml(raw: string): string {
  return raw.replace(/(<br\s*\/?>\s*){3,}/gi, '<br><br>');
}

const MAX_EMBEDDED_IMAGE_CHARS = 12_000_000;

/** Keep the readable mail, but stop a 10+ MB inline-image payload from pinning the renderer/GPU. */
export function sanitizeMailBodyHtml(raw: string): string {
  let imageBudget = MAX_EMBEDDED_IMAGE_CHARS;
  let omitted = 0;
  const html = raw.replace(/<img\b[^>]*>/gi, tag => {
    if (!/\bsrc\s*=\s*["']data:image\//i.test(tag)) return tag;
    if (tag.length <= imageBudget) {
      imageBudget -= tag.length;
      return tag;
    }
    omitted += 1;
    return "";
  });
  if (!omitted) return html;
  const note = `<div class="mail-image-omitted">为保持流畅，已省略 ${omitted} 张内嵌图片。</div>`;
  return /<body[^>]*>/i.test(html) ? html.replace(/<body([^>]*)>/i, `<body$1>${note}`) : note + html;
}

/** Wrap a stored mail body without nesting a second document when the source is already complete. */
export function buildMailBodyDocument(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  const body = normalizeMailBodyHtml(sanitizeMailBodyHtml(raw));
  const style = `<style>${BODY_STYLE}</style>`;
  // Inject last inside <head> so the reader typography wins over the mail's own p/body margins.
  if (/<\/head>/i.test(body)) return body.replace(/<\/head>/i, `${style}${ZOOM_SCRIPT}</head>`);
  if (/<head[\s>]/i.test(body)) return body.replace(/<head([^>]*)>/i, `<head$1>${style}${ZOOM_SCRIPT}`);
  if (/<html[\s>]/i.test(body)) return body.replace(/<html([^>]*)>/i, `<html$1><head>${style}${ZOOM_SCRIPT}</head>`);
  if (/<body[\s>]/i.test(body)) return `<!DOCTYPE html><html><head><meta charset="utf-8">${style}${ZOOM_SCRIPT}</head>${body.replace(/<!DOCTYPE[^>]*>/i, '')}</html>`;
  return `<!DOCTYPE html><html><head><meta charset="utf-8">${style}${ZOOM_SCRIPT}</head><body>${body}</body></html>`;
}
