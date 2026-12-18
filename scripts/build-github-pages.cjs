const fs = require('node:fs');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..');
const sourceDir = path.join(repoRoot, 'dgmu.ru');
const outputDir = path.resolve(repoRoot, process.env.GH_PAGES_OUTPUT || 'dist/github-pages');
const rawBasePath = (process.env.GH_PAGES_BASE_PATH ?? '/dgmu').trim();
const basePath = rawBasePath === '/' || rawBasePath === ''
  ? ''
  : `/${rawBasePath.replace(/^\/+|\/+$/g, '')}`;
const customDomain = (process.env.GH_PAGES_DOMAIN || '').trim().toLowerCase();

if (!fs.existsSync(path.join(sourceDir, 'index.html'))) {
  throw new Error(`Static site entry point not found: ${path.join(sourceDir, 'index.html')}`);
}

fs.rmSync(outputDir, { recursive: true, force: true });
fs.mkdirSync(path.dirname(outputDir), { recursive: true });
fs.cpSync(sourceDir, outputDir, { recursive: true });

function htmlFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) return htmlFiles(fullPath);
    return entry.isFile() && entry.name.toLowerCase().endsWith('.html') ? [fullPath] : [];
  });
}

let rewrittenSearchLinks = 0;
let rewrittenSearchForms = 0;
let rewrittenSearchScripts = 0;

for (const file of htmlFiles(outputDir)) {
  let html = fs.readFileSync(file, 'utf8');

  // Vercel rewrites / to /dgmu.ru/. A GitHub Pages project site lives under
  // /<repository>/, so give its static search links an explicit base path.
  html = html.replace(/href=(["'])\/?\?s=\1/gi, (_match, quote) => {
    rewrittenSearchLinks += 1;
    return `href=${quote}${basePath}/search.html?s=${quote}`;
  });

  html = html.replace(/<form\b[^>]*>/gi, (tag) => {
    if (!/\brole=["']search["']/i.test(tag)) return tag;
    const action = `action="${basePath}/search.html"`;
    if (/\baction=["'][^"']*["']/i.test(tag)) {
      rewrittenSearchForms += 1;
      return tag.replace(/\baction=["'][^"']*["']/i, action);
    }
    rewrittenSearchForms += 1;
    return tag.replace(/>$/, ` ${action}>`);
  });

  html = html.replace(/src=(["'])\/dgmu\.ru\/local-search\.js\1/gi, (_match, quote) => {
    rewrittenSearchScripts += 1;
    return `src=${quote}${basePath}/local-search.js${quote}`;
  });

  html = html.replace(/\bhref=(["'])([^"'#?]*?)index\.html([?#][^"']*)?\1/gi,
    (match, quote, prefix, tail = '') => {
      if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(prefix)) return match;
      if (prefix !== '' && !prefix.endsWith('/')) return match;
      return `href=${quote}${prefix || './'}${tail}${quote}`;
    });

  // Old mirror redirects use a meta refresh instead of an anchor; normalize
  // those local targets too so the broad index.html check only sees external links.
  html = html.replace(/\b(URL=)([^"'?#]*?)index\.html([?#][^"']*)?/gi,
    (match, directive, prefix, tail = '') => {
      if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(prefix)) return match;
      if (prefix !== '' && !prefix.endsWith('/')) return match;
      return `${directive}${prefix || './'}${tail}`;
    });

  fs.writeFileSync(file, html);
}

// Pagefind records site-root-relative URLs. Resolve them relative to the
// Pages site root so project sites under /dgmu/ do not escape to github.io/.
const searchScript = path.join(outputDir, 'local-search.js');
if (!fs.existsSync(searchScript)) {
  throw new Error(`Local search script not found: ${searchScript}`);
}
let searchJs = fs.readFileSync(searchScript, 'utf8');
const oldResultLink = 'link.href = new URL(item.url, siteRoot).href;';
const newResultLink = `let resultUrl = item.url;\n          if (resultUrl.startsWith('/dgmu/')) resultUrl = resultUrl.slice('/dgmu/'.length);\n          else if (resultUrl.startsWith('dgmu/')) resultUrl = resultUrl.slice('dgmu/'.length);\n          else if (resultUrl.startsWith('/')) resultUrl = resultUrl.slice(1);\n          if (resultUrl === 'index.html' || resultUrl.endsWith('/index.html'))\n            resultUrl = resultUrl.slice(0, -'index.html'.length);\n          link.href = new URL(resultUrl, siteRoot).href;`;
if (!searchJs.includes(oldResultLink)) {
  throw new Error('Could not find Pagefind result-link code in local-search.js');
}
searchJs = searchJs.replace(oldResultLink, newResultLink);
fs.writeFileSync(searchScript, searchJs);

// Jekyll otherwise skips underscore-prefixed directories such as _pagefind.
fs.writeFileSync(path.join(outputDir, '.nojekyll'), '');

if (customDomain) {
  if (customDomain.includes('/') || customDomain.includes(' ') || customDomain.includes('..')) {
    throw new Error(`Invalid GitHub Pages custom domain: ${customDomain}`);
  }
  fs.writeFileSync(path.join(outputDir, 'CNAME'), `${customDomain}\n`);
}

if (!fs.existsSync(path.join(outputDir, 'search.html')) || !fs.existsSync(path.join(outputDir, '_pagefind', 'pagefind.js'))) {
  throw new Error('Search page or Pagefind index is missing from the GitHub Pages output');
}

console.log(`GitHub Pages site built at ${path.relative(repoRoot, outputDir)}`);
console.log(`Base path: ${basePath || '/'}; custom domain: ${customDomain || '(none)'}`);
console.log(`Rewrote ${rewrittenSearchLinks} search links, ${rewrittenSearchForms} search forms, and ${rewrittenSearchScripts} search scripts.`);
