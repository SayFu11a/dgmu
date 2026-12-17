const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const siteDir = path.resolve(__dirname, '..', 'dgmu.ru');
const searchPage = 'index1919.html';

function htmlFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) return htmlFiles(fullPath);
    return entry.isFile() && entry.name.toLowerCase().endsWith('.html') ? [fullPath] : [];
  });
}

function escapeAttribute(value) {
  return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;');
}

for (const file of htmlFiles(siteDir)) {
  const relativeFile = path.relative(siteDir, file).split(path.sep).join('/');
  let html = fs.readFileSync(file, 'utf8');
  // The mirror also stores two RSS feeds and a JSON response with an .html suffix.
  // Leave those machine-readable endpoints intact.
  if (!/<html\b/i.test(html)) continue;

  const depth = path.dirname(relativeFile) === '.' ? 0 : path.dirname(relativeFile).split('/').length;
  const rootPrefix = '../'.repeat(depth);

  // Prefer the content area, falling back to body for older pages without <main>.
  const isSearchTemplate = relativeFile === searchPage || /class=["'][^"']*site-search-results/i.test(html);
  let hasMain = false;
  html = html.replace(/<main\b([^>]*)>/i, (tag, attributes) => {
    hasMain = true;
    const marker = isSearchTemplate ? 'data-pagefind-ignore' : 'data-pagefind-body';
    if (new RegExp(`\\b${marker}\\b`, 'i').test(attributes)) return tag;
    return `<main${attributes} ${marker}>`;
  });
  if (!hasMain) {
    html = html.replace(/<body\b([^>]*)>/i, (tag, attributes) => {
      const marker = isSearchTemplate ? 'data-pagefind-ignore' : 'data-pagefind-body';
      if (new RegExp(`\\b${marker}\\b`, 'i').test(attributes)) return tag;
      return `<body${attributes} ${marker}>`;
    });
  }
  html = html.replace(/<(aside|header|nav|footer)\b(?![^>]*\bdata-pagefind-ignore\b)([^>]*)>/gi,
    '<$1$2 data-pagefind-ignore>');

  // Make search icons and forms target the mirrored search template, never dgmu.ru.
  const searchLink = html.match(/<a\b[^>]*\baria-label=["']Поиск["'][^>]*>/i);
  if (searchLink) {
    const hrefMatch = searchLink[0].match(/\bhref=["']([^"']+)["']/i);
    if (hrefMatch) {
      const originalHref = hrefMatch[1];
      const isOriginalSite = /^https?:\/\/dgmu\.ru\//i.test(originalHref);
      const rawPath = originalHref.split('?')[0];
      const localPath = isOriginalSite || rawPath === '/'
        ? `${rootPrefix}${searchPage}`
        : rawPath;
      const localHref = `${localPath}?s=`;
      const updatedAnchor = searchLink[0].replace(hrefMatch[0], `href="${escapeAttribute(localHref)}"`);
      html = html.replace(searchLink[0], updatedAnchor);

      const localAction = escapeAttribute(localPath);
      html = html.replace(/<form\b[^>]*>/gi, (tag) => {
        if (!/\brole=["']search["']/i.test(tag)) return tag;
        if (/\baction=["'][^"']*["']/i.test(tag)) {
          return tag.replace(/\baction=["'][^"']*["']/i, `action="${localAction}"`);
        }
        return tag.replace(/>$/, ` action="${localAction}">`);
      });
    }
  }

  const scriptTag = `<script defer src="${escapeAttribute(`${rootPrefix}local-search.js`)}"></script>`;
  if (!html.includes('local-search.js')) {
    if (/<\/body>/i.test(html)) html = html.replace(/<\/body>/i, `${scriptTag}\n</body>`);
    else if (/<\/html>/i.test(html)) html = html.replace(/<\/html>/i, `${scriptTag}\n</html>`);
    else html += `\n${scriptTag}\n`;
  }

  fs.writeFileSync(file, html);
}

const result = spawnSync('npx', [
  '--no-install', 'pagefind',
  '--site', siteDir,
  '--output-subdir', '_pagefind',
  '--force-language', 'ru',
  '--keep-index-url',
], { stdio: 'inherit', shell: process.platform === 'win32' });

if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status || 1);
