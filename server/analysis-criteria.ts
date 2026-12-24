// Flow stores rich text as HTML. Work only with visible text in a named,
// flat acceptance list. Other formats still have case-level excerpts.
export function sourceText(value: string) {
  return value
    .replace(/<\/?(?:strong|b|i|em|u|span|a|code|s|mark|small)\b[^>]*>/gi, "")
    .replace(/<\/?(?:p|div|br|li|ol|ul|h[1-6])\b[^>]*>/gi, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

export function acceptanceList(description: string) {
  const sections = description.matchAll(
    /<(?:p|h[1-6])\b[^>]*>([\s\S]*?)<\/(?:p|h[1-6])>\s*<(ul|ol)\b[^>]*>([\s\S]*?)<\/\2>/gi,
  );
  const items: string[] = [];
  for (const [, heading, , list] of sections) {
    const last = heading.split(/<\/(?:p|h[1-6])>/i).at(-1)!;
    if (
      !/^(?:acceptance criteria|definition of done|done when|критерии при[её]мки|готово,? когда|criterii de acceptare)\s*:?$/iu.test(
        sourceText(last),
      )
    )
      continue;
    if (/<(?:ul|ol)\b/i.test(list)) continue;
    for (const [, item] of list.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)) {
      const value = sourceText(item);
      if (value) items.push(value);
    }
  }
  return items;
}
