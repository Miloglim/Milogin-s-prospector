const iconModules = import.meta.glob('../../assets/website-icons/*', {
  eager: true,
  query: '?url',
  import: 'default',
}) as Record<string, string>;

// Keys are bundled file names; the stem is the catalog id from websites.ts.
const WEBSITE_ICON_URLS: Record<string, string> = Object.fromEntries(
  Object.entries(iconModules).map(([file, url]) => [
    file.slice(file.lastIndexOf('/') + 1).replace(/\.[^.]+$/, ''),
    url,
  ]),
);

export function websiteIconUrl(id: string): string | undefined {
  return WEBSITE_ICON_URLS[id];
}
