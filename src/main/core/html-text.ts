const decodeEntities = (text: string) => text
  .replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/&lt;/gi, "<")
  .replace(/&gt;/gi, ">").replace(/&quot;/gi, '"').replace(/&#0?39;/g, "'")
  .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
  .replace(/&#(\d+);/g, (_, decimal: string) => String.fromCodePoint(Number.parseInt(decimal, 10)));

export function htmlToText(html: string): string {
  // 只有转义的结构化 HTML 才先解实体；普通文本里的 &lt;tag&gt; 要继续按字面保留。
  const structured = /&lt;\/?(?:div|p|br|style|script|span|b|strong|table|tr|td|ul|ol|li|a)\b/i.test(html);
  return (structured ? decodeEntities(html) : html)
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, " ")
    .replace(/"data:[^"]*"/g, '""')
    .replace(/\[cid:[^\]]+\]/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<li(\s[^>]*)?>/gi, "\n- ")
    .replace(/<\/li>/gi, "")
    .replace(/<\/?(p|div|tr|ul|ol|h[1-6]|table|blockquote|pre)(\s[^>]*)?\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">").replace(/&quot;/gi, '"').replace(/&#0?39;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, decimal: string) => String.fromCodePoint(Number.parseInt(decimal, 10)))
    .replace(/[ \t\r]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
