const REPLACEMENT = '\uFFFD';
export const MAIL_BODY_PREVIEW_MARKER = 'data-prospector-body-source="preview"';

export function isProvisionalMailBody(text: string | null | undefined): boolean {
  return !!text?.includes(MAIL_BODY_PREVIEW_MARKER);
}

/** Detect bodies that were decoded with the wrong charset before being cached. */
export function hasMailBodyDecodingDamage(text: string | null | undefined): boolean {
  if (!text || !text.includes(REPLACEMENT)) return false;
  let replacements = 0;
  for (const char of text) if (char === REPLACEMENT) replacements++;
  if (text.length < 4096) return replacements >= 3 && replacements >= text.length * 0.05;
  return replacements >= 20 && replacements >= text.length * 0.005;
}
