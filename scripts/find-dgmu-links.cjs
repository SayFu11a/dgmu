#!/usr/bin/env node
'use strict';

// Read-only mirror audit. All generated files are confined to reports/dgmu-links/.
const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');
const { spawnSync } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '..');
const OUTPUT_DIR = path.join(REPO_ROOT, 'reports', 'dgmu-links');
const SKIP_DIRS = new Set(['.git', 'node_modules', '_pagefind', 'dist', 'hts-cache', 'hts-tmp', 'reports']);
const SOURCE_ROOTS = [
  { label: 'dgmu.ru', directory: 'dgmu.ru', canonicalDomain: 'dgmu.ru' },
  { label: 'прием.дгму.рф', directory: 'прием.дгму.рф', canonicalDomain: new URL('https://прием.дгму.рф').hostname },
];
const IDN_DOMAIN = new URL('https://дгму.рф').hostname;
const ADMISSIONS_DOMAIN = new URL('https://прием.дгму.рф').hostname;
const DOC_EXTENSIONS = new Set(['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'rtf', 'txt', 'zip', 'rar', '7z']);
const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'ico', 'bmp', 'avif', 'tif', 'tiff']);
const MEDIA_EXTENSIONS = new Set(['mp3', 'mp4', 'webm', 'm4a', 'ogg', 'wav', 'm4v', 'mov', 'mkv', 'avi']);
const ASSET_EXTENSIONS = new Set(['css', 'js', 'mjs', 'cjs', 'json', 'woff', 'woff2', 'ttf', 'otf', 'eot', 'map']);
const LINK_ATTRIBUTES = new Set(['href', 'src', 'action', 'poster', 'data-src', 'data-href', 'data-bg']);

const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function decodeHtmlEntities(value) {
  return value
    .replace(/&amp;/gi, '&')
    .replace(/&#0*38;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;/gi, "'")
    .replace(/&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>');
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function walkTree(rootDirectory) {
  const files = [];
  const directories = [];

  function visit(absoluteDirectory, relativeDirectory) {
    let entries;
    try {
      entries = fs.readdirSync(absoluteDirectory, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => compare(a.name, b.name));
    for (const entry of entries) {
      if (entry.isDirectory() && SKIP_DIRS.has(entry.name)) continue;
      const absolutePath = path.join(absoluteDirectory, entry.name);
      const relativePath = relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        directories.push(relativePath);
        visit(absolutePath, relativePath);
      } else if (entry.isFile()) {
        files.push(relativePath);
      }
    }
  }

  visit(rootDirectory, '');
  return { files, directories };
}

function parseAttributes(tag) {
  const attributes = new Map();
  const body = tag.replace(/^<\/?[\w:-]+/, '').replace(/\/?>\s*$/, '');
  const pattern = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  let match;
  while ((match = pattern.exec(body))) {
    const name = match[1].toLowerCase();
    const value = decodeHtmlEntities(match[2] ?? match[3] ?? match[4] ?? '');
    if (!attributes.has(name)) attributes.set(name, value);
  }
  return attributes;
}

function getTagName(tag) {
  const match = tag.match(/^<\s*([\w:-]+)/);
  return match ? match[1].toLowerCase() : '';
}

function parseTargetUrl(rawValue) {
  let raw = decodeHtmlEntities(String(rawValue ?? '')).trim();
  if (!raw) return null;
  raw = raw.replace(/^[\s"'(<]+|[\s"'),;!]+$/g, '');
  if (!raw || /^(?:#|mailto:|tel:|javascript:|data:|blob:)/i.test(raw)) return null;

  let parsed;
  try {
    if (raw.startsWith('//')) parsed = new URL(`https:${raw}`);
    else if (/^https?:\/\//i.test(raw)) parsed = new URL(raw);
    else return null;
  } catch {
    return null;
  }

  if (!/^https?:$/.test(parsed.protocol)) return null;
  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (!isTargetHost(hostname)) return null;
  return { parsed, originalHost: hostname, raw };
}

function isTargetHost(hostname) {
  return hostname === 'dgmu.ru'
    || hostname.endsWith('.dgmu.ru')
    || hostname === IDN_DOMAIN
    || hostname.endsWith(`.${IDN_DOMAIN}`);
}

function canonicalHost(hostname) {
  return hostname.replace(/^www\./i, '').toLowerCase();
}

function ensureTrailingSlashForDirectory(urlPath) {
  if (!urlPath) return '/';
  if (/\.[^/]+$/.test(urlPath)) return urlPath;
  return urlPath.endsWith('/') ? urlPath : `${urlPath}/`;
}

function normalizeTargetUrl(target) {
  const { parsed, originalHost } = target;
  const host = canonicalHost(originalHost);
  let urlPath = parsed.pathname.replace(/\/{2,}/g, '/');
  urlPath = urlPath.replace(/\/index\.(?:html?|php)$/i, '/');
  if (!urlPath) urlPath = '/';
  urlPath = ensureTrailingSlashForDirectory(urlPath);
  const port = parsed.port && parsed.port !== '443' ? `:${parsed.port}` : '';
  const query = parsed.search || '';
  return {
    url: `https://${host}${port}${urlPath}${query}`,
    host,
    path: urlPath,
    query,
    hasQuery: Boolean(query),
    originalPath: parsed.pathname.replace(/\/{2,}/g, '/'),
  };
}

function classifyKind(urlPath) {
  const extension = path.posix.extname(safeDecode(urlPath)).slice(1).toLowerCase();
  if (!extension || ['html', 'htm', 'php'].includes(extension)) return 'page';
  if (DOC_EXTENSIONS.has(extension)) return 'document';
  if (IMAGE_EXTENSIONS.has(extension)) return 'image';
  if (MEDIA_EXTENSIONS.has(extension)) return 'media';
  if (ASSET_EXTENSIONS.has(extension)) return 'asset';
  return 'asset';
}

function hostFamily(host) {
  if (host === 'dgmu.ru') return { familyRoot: 'dgmu.ru', sourceDirectory: 'dgmu.ru', localRoot: 'dgmu.ru', display: 'dgmu.ru' };
  if (host.endsWith('.dgmu.ru')) {
    return { familyRoot: 'dgmu.ru', sourceDirectory: 'dgmu.ru', localRoot: `dgmu.ru/_hosts/${host}`, display: host };
  }
  if (host === ADMISSIONS_DOMAIN) {
    return { familyRoot: ADMISSIONS_DOMAIN, sourceDirectory: 'прием.дгму.рф', localRoot: 'прием.дгму.рф', display: 'прием.дгму.рф' };
  }
  if (host === IDN_DOMAIN || host.endsWith(`.${IDN_DOMAIN}`)) {
    return { familyRoot: IDN_DOMAIN, sourceDirectory: null, localRoot: `прием.дгму.рф/_hosts/${host}`, display: host };
  }
  return { familyRoot: host, sourceDirectory: null, localRoot: host, display: host };
}

function candidatePaths(rootLabel, urlPath) {
  const decodedPath = safeDecode(urlPath).replace(/\/{2,}/g, '/');
  const encodedPath = urlPath.replace(/\/{2,}/g, '/');
  const pathVariants = [...new Set([decodedPath, encodedPath])];
  const results = [];

  for (const variant of pathVariants) {
    const relative = variant.replace(/^\/+/, '');
    if (!relative) {
      results.push(`${rootLabel}/index.html`);
      continue;
    }
    if (relative.endsWith('/')) {
      const base = relative.slice(0, -1);
      results.push(`${rootLabel}/${base}/index.html`, `${rootLabel}/${base}.html`, `${rootLabel}/${base}`);
    } else if (/\.[^/]+$/.test(relative)) {
      results.push(`${rootLabel}/${relative}`);
    } else {
      results.push(`${rootLabel}/${relative}/index.html`, `${rootLabel}/${relative}.html`, `${rootLabel}/${relative}`);
    }
  }
  return [...new Set(results)];
}

function makeFileIndex(rootDirectory, tree) {
  const exactFiles = new Set(tree.files.map((file) => `${rootDirectory}/${file}`));
  const lowerFileMap = new Map([...exactFiles].map((file) => [file.toLowerCase(), file]));
  const lowerFiles = new Set(lowerFileMap.keys());
  const dirsByBase = new Map();
  for (const directory of tree.directories) {
    const base = path.posix.basename(directory).toLowerCase();
    if (!dirsByBase.has(base)) dirsByBase.set(base, []);
    dirsByBase.get(base).push(directory);
  }
  for (const values of dirsByBase.values()) values.sort(compare);

  const filesByDirectory = new Map();
  for (const file of tree.files) {
    const directory = path.posix.dirname(file);
    if (!filesByDirectory.has(directory)) filesByDirectory.set(directory, []);
    filesByDirectory.get(directory).push(path.posix.basename(file));
  }
  for (const values of filesByDirectory.values()) values.sort(compare);

  return { exactFiles, lowerFiles, lowerFileMap, dirsByBase, filesByDirectory, rootDirectory };
}

function resolveLocalPath(fileIndex, family, urlPath) {
  const candidates = candidatePaths(family.localRoot, urlPath);
  for (const candidate of candidates) {
    if (fileIndex.exactFiles.has(candidate) || fileIndex.lowerFiles.has(candidate.toLowerCase())) {
      return { status: 'present', expectedLocalPath: candidate, foundLocalPath: candidate };
    }
  }
  return { status: 'missing', expectedLocalPath: candidates[0] || `${family.localRoot}/index.html`, foundLocalPath: null };
}

function queryVariantExists(fileIndex, family, urlPath, query) {
  const baseCandidates = candidatePaths(family.localRoot, urlPath);
  const safeQuery = query.replace(/^\?/, '').replace(/[^a-z0-9._=-]+/gi, '_');
  for (const candidate of baseCandidates) {
    const parent = path.posix.dirname(candidate.slice(family.localRoot.length + 1));
    const basename = path.posix.basename(candidate);
    const directoryFiles = fileIndex.filesByDirectory.get(parent === '.' ? '' : parent) || [];
    const escaped = basename.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const hashedPattern = new RegExp(`^${escaped}(?:[._-][a-z0-9_-]{4,})?\\.(?:html?|php)$`, 'i');
    for (const fileName of directoryFiles) {
      const relativeCandidate = `${family.localRoot}/${parent === '.' ? '' : `${parent}/`}${fileName}`;
      if (relativeCandidate === candidate && safeQuery === '') continue;
      if (fileName.includes('?') || fileName.includes(safeQuery) || hashedPattern.test(fileName)) return relativeCandidate;
    }
  }
  return null;
}

function parseSrcset(value) {
  return String(value).split(',').map((candidate) => candidate.trim().split(/\s+/)[0]).filter(Boolean);
}

function extractCssUrls(cssText) {
  const results = [];
  const pattern = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)'"\s][^)]*?))\s*\)/gi;
  let match;
  while ((match = pattern.exec(cssText))) results.push((match[1] ?? match[2] ?? match[3] ?? '').trim());
  return results;
}

function extractCodeUrls(text) {
  const results = [];
  const pattern = /(?:https?:)?\/\/[^\s"'<>`\\]+/gi;
  let match;
  while ((match = pattern.exec(text))) results.push(match[0].replace(/[.,;!:)\]}]+$/g, ''));
  return results.filter(Boolean);
}

function extractRefreshUrl(content) {
  const match = String(content).match(/(?:^|;)\s*url\s*=\s*(?:"([^"]*)"|'([^']*)'|([^;]+))/i);
  return match ? (match[1] ?? match[2] ?? match[3] ?? '').trim() : null;
}

function extractRedirectDetails(html) {
  let metaTarget = null;
  const metaPattern = /<meta\b[^>]*>/gi;
  let match;
  while ((match = metaPattern.exec(html))) {
    const attrs = parseAttributes(match[0]);
    if ((attrs.get('http-equiv') || '').trim().toLowerCase() === 'refresh') {
      metaTarget = extractRefreshUrl(attrs.get('content') || '');
      if (metaTarget) break;
    }
  }

  const movedTitle = /<title\b[^>]*>[\s\S]*?page\s+has\s+moved[\s\S]*?<\/title\s*>/i.test(html);
  const shortFile = Buffer.byteLength(html, 'utf8') < 2048;
  const locationPattern = /(?:(?:window|document)\s*\.\s*)?location(?:\s*\.\s*href)?\s*(?:\.\s*replace\s*\(|=)\s*(['"])(.*?)\1/ig;
  const locationMatch = shortFile ? locationPattern.exec(html) : null;
  const locationTarget = locationMatch ? locationMatch[2].trim() : null;
  const isStub = Boolean(metaTarget || movedTitle || locationTarget);
  if (!isStub) return null;

  return {
    detectedBy: [
      ...(metaTarget ? ['meta-refresh'] : []),
      ...(movedTitle ? ['page-has-moved-title'] : []),
      ...(locationTarget ? ['short-file-location'] : []),
    ],
    targetHref: metaTarget || locationTarget || null,
  };
}

function normalizeParsedUrl(parsed) {
  let urlPath = parsed.pathname.replace(/\/{2,}/g, '/').replace(/\/index\.(?:html?|php)$/i, '/');
  if (!urlPath) urlPath = '/';
  urlPath = ensureTrailingSlashForDirectory(urlPath);
  const port = parsed.port && !((parsed.protocol === 'https:' && parsed.port === '443') || (parsed.protocol === 'http:' && parsed.port === '80')) ? `:${parsed.port}` : '';
  return `${parsed.protocol}//${canonicalHost(parsed.hostname)}${port}${urlPath}${parsed.search}`;
}

function findExistingLocalPath(root, urlPath) {
  for (const candidate of candidatePaths(root.directory, urlPath)) {
    if (root.fileIndex.exactFiles.has(candidate)) return candidate;
    const caseInsensitiveMatch = root.fileIndex.lowerFileMap.get(candidate.toLowerCase());
    if (caseInsensitiveMatch) return caseInsensitiveMatch;
  }
  return null;
}

function resolveRedirectTarget(rawHref, sourceRoot, sourceRelativePath, roots) {
  if (!rawHref) return { normalizedUrl: null, targetRoot: null, targetLocalFile: null, parsed: null };
  try {
    const base = `https://${sourceRoot.canonicalDomain}${sourcePageUrlPath(sourceRelativePath)}`;
    const parsed = new URL(decodeHtmlEntities(rawHref.trim()), base);
    if (!['http:', 'https:'].includes(parsed.protocol)) return { normalizedUrl: null, targetRoot: null, targetLocalFile: null, parsed: null };
    const targetRoot = [...roots.values()].find((root) => canonicalHost(root.canonicalDomain) === canonicalHost(parsed.hostname)) || null;
    return {
      normalizedUrl: normalizeParsedUrl(parsed),
      targetRoot,
      targetLocalFile: targetRoot ? findExistingLocalPath(targetRoot, parsed.pathname) : null,
      parsed,
    };
  } catch {
    return { normalizedUrl: null, targetRoot: null, targetLocalFile: null, parsed: null };
  }
}

function sourcePageUrlPath(sourceRelativePath) {
  const normalized = sourceRelativePath.replace(/\\/g, '/');
  if (normalized === 'index.html' || normalized === 'index.htm') return '/';
  if (/\/index\.(?:html?|php)$/i.test(normalized)) return `/${normalized.replace(/\/index\.(?:html?|php)$/i, '/')}`;
  return `/${normalized}`;
}

function resolveRelativeUrl(rawValue, sourceRoot, sourceRelativePath) {
  let raw = decodeHtmlEntities(String(rawValue ?? '')).trim();
  if (!raw || /^(?:#|mailto:|tel:|javascript:|data:|blob:)/i.test(raw)) return null;
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(raw) && !raw.startsWith('/')) return null;
  if (raw.startsWith('//') || /^https?:\/\//i.test(raw)) return null;

  raw = raw.replace(/^["'<(\s]+|["'>),;\s]+$/g, '');
  if (!raw) return null;
  const basePath = sourcePageUrlPath(sourceRelativePath);
  try {
    const resolved = new URL(raw, `https://mirror.invalid${basePath}`);
    const pathname = resolved.pathname.replace(/\/{2,}/g, '/');
    const family = { localRoot: sourceRoot };
    return { pathname, query: resolved.search, fragment: resolved.hash, display: `${sourceRoot}${pathname}${resolved.search}${resolved.hash}`, family };
  } catch {
    return null;
  }
}

function extractHtmlReferences(html, callback) {
  // Keep script opening tags (and their src attributes), but do not mistake HTML-looking
  // strings inside JavaScript for real markup attributes.
  const markup = html.replace(/(<script\b[^>]*>)[\s\S]*?(<\/script\s*>)/gi, '$1$2');
  const tagPattern = /<[a-z][^>]*>/gi;
  let tagMatch;
  while ((tagMatch = tagPattern.exec(markup))) {
    const tag = tagMatch[0];
    const tagName = getTagName(tag);
    const attrs = parseAttributes(tag);
    const rels = (attrs.get('rel') || '').toLowerCase().split(/\s+/).filter(Boolean);
    const isMetaHref = tagName === 'link' && rels.some((rel) => ['canonical', 'alternate', 'sitemap'].includes(rel));

    for (const [name, value] of attrs) {
      if (!LINK_ATTRIBUTES.has(name) && name !== 'srcset') continue;
      const values = name === 'srcset' ? parseSrcset(value) : [value];
      for (const item of values) {
        let role = ['src', 'poster', 'data-src', 'data-bg', 'srcset'].includes(name) ? 'resource' : 'navigation';
        if (name === 'href' && isMetaHref) role = 'meta';
        callback(item, [role], { tagName, attribute: name, attrs, rawTag: tag });
      }
    }

    if (tagName === 'meta') {
      const name = (attrs.get('name') || '').toLowerCase();
      const property = (attrs.get('property') || '').toLowerCase();
      const httpEquiv = (attrs.get('http-equiv') || '').toLowerCase();
      const content = attrs.get('content') || '';
      if (httpEquiv === 'refresh') {
        const refreshUrl = extractRefreshUrl(content);
        if (refreshUrl) callback(refreshUrl, ['meta'], { tagName, attribute: 'content', attrs, rawTag: tag });
      } else if (property === 'og:url' || property === 'og:image' || name.startsWith('twitter:') || name === 'sitemap' || name === 'robots') {
        callback(content, ['meta'], { tagName, attribute: 'content', attrs, rawTag: tag });
      }
    }

    const style = attrs.get('style');
    if (style) for (const cssUrl of extractCssUrls(style)) callback(cssUrl, ['resource'], { tagName, attribute: 'style', attrs, rawTag: tag });
  }

  const stylePattern = /<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi;
  let styleMatch;
  while ((styleMatch = stylePattern.exec(html))) {
    for (const cssUrl of extractCssUrls(styleMatch[1])) callback(cssUrl, ['resource'], { tagName: 'style', attribute: 'url()', attrs: new Map(), rawTag: '<style>' });
  }
}

function isMetaOrCodePath(urlPath) {
  const decoded = safeDecode(urlPath).toLowerCase();
  return /\/(?:robots\.txt|sitemap(?:-[^/]+)?\.xml)$/.test(decoded);
}

function rolePriority(role) {
  return { navigation: 0, resource: 1, meta: 2, code: 3 }[role] ?? 9;
}

function stableRoleValue(roles) {
  const ordered = [...roles].sort((a, b) => rolePriority(a) - rolePriority(b) || compare(a, b));
  return ordered.length === 1 ? ordered[0] : ordered;
}

function formatHostList(hostCounts, hostDisplay) {
  return [...hostCounts.keys()].sort(compare).map((host) => {
    const display = hostDisplay.get(host) || host;
    const family = hostFamily(host);
    const isSubdomain = host !== family.familyRoot;
    return `- ${display}${display !== host ? ` (${host})` : ''}${isSubdomain ? ' [subdomain]' : ' [root]'}: ${hostCounts.get(host)} URL(s)`;
  });
}

function main() {
  const roots = new Map();
  let htmlFilesScanned = 0;
  let codeFilesScanned = 0;
  for (const definition of SOURCE_ROOTS) {
    const absoluteRoot = path.join(REPO_ROOT, definition.directory);
    if (!fs.existsSync(absoluteRoot)) continue;
    const tree = walkTree(absoluteRoot);
    roots.set(definition.directory, { ...definition, absoluteRoot, ...tree, fileIndex: makeFileIndex(definition.directory, tree) });
  }

  const byLabel = new Map([...roots.values()].map((root) => [root.label, root]));
  const records = new Map();
  const roleOccurrences = new Map();
  const sourceOccurrences = new Map();
  const hostCounts = new Map();
  const hostDisplay = new Map();
  const brokenRelative = new Map();

  function addTarget(rawValue, roles, sourcePath, originalValue = rawValue) {
    const target = parseTargetUrl(rawValue);
    if (!target) return null;
    const normalized = normalizeTargetUrl(target);
    if (isMetaOrCodePath(normalized.path)) roles = [...new Set([...roles, 'meta'])];
    const kind = classifyKind(target.parsed.pathname);
    let record = records.get(normalized.url);
    if (!record) {
      record = {
        url: normalized.url,
        host: normalized.host,
        kind,
        roles: new Set(),
        count: 0,
        hasQuery: normalized.hasQuery,
        path: normalized.path,
        query: normalized.query,
        originalHosts: new Set(),
        sources: [],
        _sourceKeys: new Set(),
      };
      records.set(normalized.url, record);
    }
    record.count += 1;
    record.originalHosts.add(target.originalHost);
    for (const role of roles) {
      record.roles.add(role);
      roleOccurrences.set(role, (roleOccurrences.get(role) || 0) + 1);
    }
    hostCounts.set(normalized.host, (hostCounts.get(normalized.host) || 0) + 1);
    hostDisplay.set(normalized.host, normalized.host === IDN_DOMAIN ? 'дгму.рф' : normalized.host);
    sourceOccurrences.set(sourcePath, (sourceOccurrences.get(sourcePath) || 0) + 1);
    const sourceKey = `${sourcePath}\0${originalValue}`;
    if (record.sources.length < 5 && !record._sourceKeys.has(sourceKey)) {
      record._sourceKeys.add(sourceKey);
      record.sources.push({ file: sourcePath, href: String(originalValue).trim() });
    }
    return { record, target, normalized };
  }

  function checkBrokenRelative(rawValue, sourceRoot, sourcePath) {
    const resolved = resolveRelativeUrl(rawValue, sourceRoot, sourcePath.slice(sourceRoot.length + 1));
    if (!resolved) return;
    const root = byLabel.get(sourceRoot);
    if (!root) return;
    const found = resolveLocalPath(root.fileIndex, { localRoot: sourceRoot }, resolved.pathname);
    if (found.status === 'present') return;

    const basename = path.posix.basename(resolved.pathname.replace(/\/$/, '')).toLowerCase();
    const candidates = root.fileIndex.dirsByBase.get(basename) || [];
    const suggestedTarget = candidates.length === 1 ? `${candidates[0]}/` : null;
    const key = `${sourcePath}\0${rawValue}\0${resolved.display}`;
    if (!brokenRelative.has(key)) {
      brokenRelative.set(key, {
        source: sourcePath,
        href: String(rawValue).trim(),
        resolvedTo: resolved.display,
        suggestedTarget,
      });
    }
  }

  for (const root of roots.values()) {
    for (const relativePath of root.files) {
      const extension = path.extname(relativePath).toLowerCase();
      const sourcePath = `${root.label}/${relativePath}`;
      const absolutePath = path.join(root.absoluteRoot, ...relativePath.split('/'));

      if (extension === '.html' || extension === '.htm') {
        htmlFilesScanned += 1;
        const html = fs.readFileSync(absolutePath, 'utf8');
        extractHtmlReferences(html, (raw, roles, context) => {
          addTarget(raw, roles, sourcePath, raw);
          checkBrokenRelative(raw, root.directory, sourcePath);
        });
      } else if (['.css', '.js', '.mjs', '.cjs', '.json'].includes(extension)) {
        codeFilesScanned += 1;
        const source = fs.readFileSync(absolutePath, 'utf8');
        if (extension === '.css') {
          for (const raw of extractCssUrls(source)) {
            addTarget(raw, ['resource', 'code'], sourcePath, raw);
            checkBrokenRelative(raw, root.directory, sourcePath);
          }
        }
        for (const raw of extractCodeUrls(source)) addTarget(raw, ['code'], sourcePath, raw);
      }
    }
  }

  const stubRecords = [];
  const stubByFile = new Map();
  for (const root of roots.values()) {
    for (const relativePath of root.files) {
      if (!['.html', '.htm'].includes(path.extname(relativePath).toLowerCase())) continue;
      const html = fs.readFileSync(path.join(root.absoluteRoot, ...relativePath.split('/')), 'utf8');
      const redirect = extractRedirectDetails(html);
      if (!redirect) continue;
      const file = `${root.directory}/${relativePath}`;
      const resolvedTarget = resolveRedirectTarget(redirect.targetHref, root, relativePath, roots);
      const stub = {
        key: file,
        file,
        detectedBy: redirect.detectedBy,
        targetHref: redirect.targetHref,
        targetUrl: resolvedTarget.normalizedUrl,
        targetRoot: resolvedTarget.targetRoot,
        targetLocalFile: resolvedTarget.targetLocalFile,
        targetFilePresent: Boolean(resolvedTarget.targetLocalFile),
        incomingLinks: new Map(),
      };
      stubRecords.push(stub);
      stubByFile.set(file, stub);
    }
  }

  for (const root of roots.values()) {
    for (const relativePath of root.files) {
      if (!['.html', '.htm'].includes(path.extname(relativePath).toLowerCase())) continue;
      const html = fs.readFileSync(path.join(root.absoluteRoot, ...relativePath.split('/')), 'utf8');
      const sourceFile = `${root.directory}/${relativePath}`;
      extractHtmlReferences(html, (raw, roles, context) => {
        if (context.attribute !== 'href' || !['a', 'area'].includes(context.tagName)) return;
        const target = resolveRedirectTarget(raw, root, relativePath, roots);
        if (!target.targetRoot || !target.targetLocalFile) return;
        const stub = stubByFile.get(target.targetLocalFile);
        if (!stub) return;
        const incomingKey = `${sourceFile}\0${String(raw).trim()}`;
        const incoming = stub.incomingLinks.get(incomingKey) || { source: sourceFile, href: String(raw).trim(), count: 0 };
        incoming.count += 1;
        stub.incomingLinks.set(incomingKey, incoming);
      });
    }
  }

  function traceStub(stub, visited = []) {
    const chain = [...visited, stub.file];
    if (!stub.targetUrl || !stub.targetRoot || !stub.targetLocalFile) {
      return { status: 'missing', terminalStatus: 'missing', finalTargetUrl: stub.targetUrl, chain, cycle: false };
    }
    const nextStub = stubByFile.get(stub.targetLocalFile);
    if (!nextStub) {
      return { status: 'present', terminalStatus: 'present', finalTargetUrl: stub.targetUrl, chain, cycle: false };
    }
    if (chain.includes(nextStub.file)) {
      return { status: 'stub-chain', terminalStatus: 'stub-chain', finalTargetUrl: nextStub.targetUrl, chain: [...chain, nextStub.file], cycle: true };
    }
    const tail = traceStub(nextStub, chain);
    return { ...tail, status: 'stub-chain' };
  }

  for (const stub of stubRecords) {
    stub.targetIsStub = Boolean(stub.targetLocalFile && stubByFile.has(stub.targetLocalFile));
    const trace = traceStub(stub);
    stub.targetStatus = trace.status;
    stub.terminalStatus = trace.terminalStatus;
    stub.finalTargetUrl = trace.finalTargetUrl;
    stub.redirectChain = trace.chain;
    stub.cycle = trace.cycle;
    stub.incoming = [...stub.incomingLinks.values()].sort((a, b) => compare(a.source, b.source) || compare(a.href, b.href));
    stub.inboundFileCount = new Set(stub.incoming.map((item) => item.source)).size;
    stub.inboundLinkCount = stub.incoming.reduce((sum, item) => sum + item.count, 0);
    delete stub.incomingLinks;
    delete stub.targetRoot;
  }
  stubRecords.sort((a, b) => compare(a.file, b.file));

  const serializedRecords = [...records.values()].map((record) => {
    const family = hostFamily(record.host);
    let status;
    let expectedLocalPath;
    const root = family.sourceDirectory ? roots.get(family.sourceDirectory) : null;
    if (record.hasQuery) {
      const queryMatch = root && queryVariantExists(root.fileIndex, family, record.path, record.query);
      status = queryMatch ? 'present' : 'unknown';
      expectedLocalPath = queryMatch || candidatePaths(family.localRoot, record.path)[0];
    } else {
      const found = root ? resolveLocalPath(root.fileIndex, family, record.path) : { status: 'missing', expectedLocalPath: candidatePaths(family.localRoot, record.path)[0] };
      status = found.status;
      expectedLocalPath = found.expectedLocalPath;
    }
    return {
      url: record.url,
      host: record.host,
      kind: record.kind,
      role: stableRoleValue(record.roles),
      status,
      expectedLocalPath,
      hasQuery: record.hasQuery,
      count: record.count,
      sources: record.sources,
      _roles: [...record.roles],
      _originalHosts: [...record.originalHosts],
    };
  }).sort((a, b) => compare(a.url, b.url));

  const roleList = (record) => Array.isArray(record.role) ? record.role : [record.role];
  const downloadKinds = new Set(['page', 'document', 'image', 'media']);
  const downloadRoles = new Set(['navigation', 'resource']);
  const toDownload = serializedRecords.filter((record) =>
    record.status === 'missing'
    && downloadKinds.has(record.kind)
    && roleList(record).some((role) => downloadRoles.has(role)));

  function isCleanRootPage(url) {
    try {
      const parsed = new URL(url);
      if (parsed.hostname !== 'dgmu.ru' || parsed.search) return false;
      if (classifyKind(parsed.pathname) !== 'page') return false;
      const pathname = safeDecode(parsed.pathname).toLowerCase();
      return !/(?:^|\/)(?:wp-json|wp-admin|feed)(?:\/|$)/.test(pathname)
        && !/(?:^|\/)xmlrpc(?:\.php)?(?:\/|$)/.test(pathname)
        && !/[?&]replytocom(?:=|&|$)/i.test(url);
    } catch {
      return false;
    }
  }

  const pageDownloadUrls = new Set(serializedRecords
    .filter((record) => record.status === 'missing' && record.kind === 'page' && record.host === 'dgmu.ru' && !record.hasQuery && isCleanRootPage(record.url))
    .map((record) => record.url));
  for (const stub of stubRecords) {
    if (stub.terminalStatus === 'missing' && stub.finalTargetUrl && isCleanRootPage(stub.finalTargetUrl)) {
      pageDownloadUrls.add(stub.finalTargetUrl);
    }
  }
  const pagesToDownload = [...pageDownloadUrls].sort(compare);
  const pagesToDownloadText = `${pagesToDownload.join('\n')}${pagesToDownload.length ? '\n' : ''}`;
  const documentsNotMirrored = serializedRecords
    .filter((record) => record.kind === 'document' && record.status === 'missing')
    .sort((a, b) => compare(a.url, b.url));
  const documentsNotMirroredText = [
    '# Ссылок на URL\tURL; документы не скачивать автоматически.',
    ...documentsNotMirrored.map((record) => `${record.count}\t${record.url}`),
    '',
  ].join('\n');

  const perHost = new Map();
  for (const record of toDownload) {
    if (!perHost.has(record.host)) perHost.set(record.host, []);
    perHost.get(record.host).push(record);
  }

  const countsByKind = new Map();
  const countsByStatus = new Map();
  for (const record of serializedRecords) {
    countsByKind.set(record.kind, (countsByKind.get(record.kind) || 0) + 1);
    countsByStatus.set(record.status, (countsByStatus.get(record.status) || 0) + 1);
  }

  const topSources = [...sourceOccurrences.entries()]
    .sort((a, b) => b[1] - a[1] || compare(a[0], b[0]))
    .slice(0, 20);
  const hostLines = formatHostList(hostCounts, hostDisplay);
  const summary = [
    'dgmu.ru mirror link audit',
    `HTML files scanned: ${htmlFilesScanned}`,
    `CSS/JS/JSON files scanned: ${codeFilesScanned}`,
    `Unique normalized URLs: ${serializedRecords.length}`,
    `Occurrences: ${[...records.values()].reduce((sum, record) => sum + record.count, 0)}`,
    '',
    'By kind (unique URLs):',
    ...[...countsByKind.entries()].sort((a, b) => compare(a[0], b[0])).map(([name, count]) => `  ${name}: ${count}`),
    '',
    'By role (occurrences):',
    ...[...roleOccurrences.entries()].sort((a, b) => compare(a[0], b[0])).map(([name, count]) => `  ${name}: ${count}`),
    '',
    'By status (unique URLs):',
    ...[...countsByStatus.entries()].sort((a, b) => compare(a[0], b[0])).map(([name, count]) => `  ${name}: ${count}`),
    '',
    `URLs to download: ${toDownload.length}`,
    '',
    'Top 20 source pages by target-link occurrences:',
    ...(topSources.length ? topSources.map(([file, count]) => `  ${count}\t${file}`) : ['  (none)']),
    '',
    'Target hosts found (subdomains listed separately):',
    ...(hostLines.length ? hostLines : ['  (none)']),
    '',
  ].join('\n');

  const linksForJson = serializedRecords.map(({ _roles, _originalHosts, ...record }) => record);
  const metaAndCode = serializedRecords.filter((record) => roleList(record).some((role) => role === 'meta' || role === 'code'));
  const brokenRelativeList = [...brokenRelative.values()].sort((a, b) => compare(a.source, b.source) || compare(a.href, b.href) || compare(a.resolvedTo, b.resolvedTo));
  const redirectStubsJson = stubRecords.map(({ key, ...stub }) => stub);
  const redirectStubLines = ['# Файл-заглушка\tURL цели\tСтатус цели\tСсылающихся файлов\tСсылок'];
  for (const stub of stubRecords) {
    redirectStubLines.push(`${stub.file}\t${stub.targetUrl || '(цель не определена)'}\t${stub.targetStatus}\t${stub.inboundFileCount}\t${stub.inboundLinkCount}`);
    for (const incoming of stub.incoming) {
      redirectStubLines.push(`  <- ${incoming.source}\thref=${incoming.href}${incoming.count > 1 ? `\tповторов=${incoming.count}` : ''}`);
    }
  }
  const redirectStubsText = `${redirectStubLines.join('\n')}\n`;
  const stubStatusCounts = new Map([['present', 0], ['missing', 0], ['stub-chain', 0]]);
  for (const stub of stubRecords) stubStatusCounts.set(stub.targetStatus, (stubStatusCounts.get(stub.targetStatus) || 0) + 1);
  const topStubs = [...stubRecords]
    .sort((a, b) => b.inboundLinkCount - a.inboundLinkCount || compare(a.file, b.file))
    .slice(0, 20);
  const samplePage = [...sourceOccurrences.entries()]
    .filter(([source, count]) => source.startsWith('dgmu.ru/wp-content/uploads/') && source.toLowerCase().endsWith('.html') && count >= 96)
    .sort((a, b) => b[1] - a[1] || compare(a[0], b[0]))[0];
  let sampleAnalysis = 'Пример HTML-файла из wp-content/uploads с 96 ссылками не найден в этом зеркале.';
  let sampleLines = [];
  if (samplePage) {
    const [samplePath, sampleLinkCount] = samplePage;
    const sampleAbsolute = path.join(REPO_ROOT, ...samplePath.split('/'));
    const sampleHtml = fs.readFileSync(sampleAbsolute, 'utf8');
    const sampleText = sampleHtml.split(/\r?\n/);
    sampleLines = sampleText.slice(0, 15);
    const isErrorTemplate = /class=["'][^"']*error404/i.test(sampleHtml) && /<h1[^>]*>\s*404\s*<\/h1>/i.test(sampleHtml);
    const title = (sampleHtml.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i) || [null, ''])[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    sampleAnalysis = `Проверен ${samplePath} (${sampleLinkCount} найденных ссылок): ${isErrorTemplate ? 'это HTML-шаблон ошибки WordPress 404, а не настоящая страница документа и не копия главной' : 'тип страницы требует отдельной ручной интерпретации'}; заголовок страницы: «${title}». Навигация и общие ресурсы шаблона объясняют повторяющиеся ссылки.`;
  }
  const summaryV2 = [
    'Аудит редирект-заглушек и список страниц для докачки',
    `HTML redirect stubs: ${stubRecords.length}`,
    `Цель уже является обычной страницей зеркала (present): ${stubStatusCounts.get('present')}`,
    `Цель отсутствует в зеркале (missing): ${stubStatusCounts.get('missing')}`,
    `Цель ведёт на другую заглушку / цепочка (stub-chain): ${stubStatusCounts.get('stub-chain')}`,
    `Строк в pages-to-download.txt: ${pagesToDownload.length}`,
    `Размер pages-to-download.txt: ${Buffer.byteLength(pagesToDownloadText, 'utf8')} bytes`,
    '',
    'Топ-20 заглушек по входящим ссылкам:',
    ...(topStubs.length ? topStubs.map((stub) => `  ${stub.inboundLinkCount}\t${stub.file}\t=> ${stub.targetUrl || '(цель не определена)'}\t[${stub.targetStatus}]`) : ['  (заглушек нет)']),
    '',
    sampleAnalysis,
    ...(samplePage ? [`Путь примера: ${samplePage[0]}`, 'Первые 15 строк:'] : []),
    ...sampleLines,
    '',
  ].join('\n').replace(/\n+$/, '\n');

  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUTPUT_DIR, 'summary.txt'), summary, 'utf8');
  fs.writeFileSync(path.join(OUTPUT_DIR, 'links.json'), `${JSON.stringify(linksForJson, null, 2)}\n`, 'utf8');
  fs.writeFileSync(path.join(OUTPUT_DIR, 'urls-to-download.txt'), `${toDownload.map((record) => record.url).join('\n')}${toDownload.length ? '\n' : ''}`, 'utf8');
  for (const [host, hostRecords] of [...perHost.entries()].sort((a, b) => compare(a[0], b[0]))) {
    const safeHost = host.replace(/[^a-z0-9.-]/gi, '_');
    fs.writeFileSync(path.join(OUTPUT_DIR, `urls-to-download__${safeHost}.txt`), `${hostRecords.map((record) => record.url).join('\n')}${hostRecords.length ? '\n' : ''}`, 'utf8');
  }
  fs.writeFileSync(path.join(OUTPUT_DIR, 'meta-and-code-links.txt'), `${metaAndCode.map((record) => `${stableRoleValue(new Set(roleList(record)))}\t${record.status}\t${record.url}`).join('\n')}${metaAndCode.length ? '\n' : ''}`, 'utf8');
  fs.writeFileSync(path.join(OUTPUT_DIR, 'broken-relative-links.json'), `${JSON.stringify(brokenRelativeList, null, 2)}\n`, 'utf8');
  fs.writeFileSync(path.join(OUTPUT_DIR, 'broken-relative-links.txt'), `${brokenRelativeList.map((item) => `${item.source}\t${item.href}\t=> ${item.resolvedTo}${item.suggestedTarget ? `\tSuggested: ${item.suggestedTarget}` : ''}`).join('\n')}${brokenRelativeList.length ? '\n' : ''}`, 'utf8');
  fs.writeFileSync(path.join(OUTPUT_DIR, 'redirect-stubs.json'), `${JSON.stringify(redirectStubsJson, null, 2)}\n`, 'utf8');
  fs.writeFileSync(path.join(OUTPUT_DIR, 'redirect-stubs.txt'), redirectStubsText, 'utf8');
  fs.writeFileSync(path.join(OUTPUT_DIR, 'pages-to-download.txt'), pagesToDownloadText, 'utf8');
  fs.writeFileSync(path.join(OUTPUT_DIR, 'documents-not-mirrored.txt'), documentsNotMirroredText, 'utf8');
  fs.writeFileSync(path.join(OUTPUT_DIR, 'summary-v2.txt'), summaryV2, 'utf8');

  const httrackHelp = spawnSync('httrack', ['--help'], { encoding: 'utf8', stdio: 'pipe' });
  const httrackAvailable = !httrackHelp.error;
  const httrackHelpText = `${httrackHelp.stdout || ''}\n${httrackHelp.stderr || ''}`;
  const httrackCommandVerified = httrackAvailable && /-%L/.test(httrackHelpText) && /-r\b/.test(httrackHelpText);
  const readme = [
    '# dgmu.ru mirror link reports',
    '',
    'Создано скриптом `node scripts/find-dgmu-links.cjs`. Скрипт только читает файлы зеркал и записывает отчёты в эту папку.',
    '',
    '## Основные файлы',
    '',
    '- `summary.txt` — сводка сканирования и найденных целевых хостов.',
    '- `links.json` — уникальные нормализованные URL, роли, наличие в зеркале и источники.',
    '- `pages-to-download.txt` — короткий список недостающих страниц dgmu.ru; основной список для HTTrack.',
    '- `documents-not-mirrored.txt` — отсутствующие документы и число ссылок на каждый; не для автоматической загрузки.',
    '- `redirect-stubs.json` / `.txt` — редирект-заглушки, цепочки и ведущие на них href.',
    '- `summary-v2.txt` — сводка заглушек и проверка HTML-примера из uploads.',
    '- `urls-to-download.txt` — расширенный список недостающих страниц, документов, изображений и медиа.',
    '- `urls-to-download__<host>.txt` — расширенный список, разбитый по хостам.',
    '- `meta-and-code-links.txt` — ссылки из метаданных и кода для ручной проверки.',
    '- `broken-relative-links.json` / `.txt` — относительные ссылки, для которых не найден локальный файл.',
    '',
    '## HTTrack',
    '',
    !httrackAvailable
      ? 'HTTrack не установлен в среде выполнения, поэтому команда ниже не проверена локально.'
      : httrackCommandVerified
        ? 'HTTrack найден в PATH; параметры списка URL и глубины подтверждены локальной справкой.'
        : 'HTTrack найден в PATH, но параметры команды не удалось подтвердить по локальной справке; проверьте их перед запуском.',
    '',
    'Из этой папки выполните:',
    '',
    '```sh',
    'httrack -%L "pages-to-download.txt" -O "./hts-out" -r0 -v',
    '```',
    '',
    'Глубина `-r0` не обходит страницы сверх перечисленных URL; список содержит адреса разных целевых хостов. Для отдельного поддомена укажите соответствующий `urls-to-download__<host>.txt` в параметре `-%L`. Скрипт не запускает HTTrack; перед загрузкой проверьте синтаксис команды. Не загружайте URL из `meta-and-code-links.txt` без отдельной проверки.',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(OUTPUT_DIR, 'README.md'), readme, 'utf8');

  console.log(`HTML scanned: ${htmlFilesScanned}; CSS/JS/JSON scanned: ${codeFilesScanned}`);
  console.log(`Unique URLs: ${serializedRecords.length}; URLs to download: ${toDownload.length}`);
  console.log(`Pagefind-independent mirror presence check complete; reports: ${path.relative(REPO_ROOT, OUTPUT_DIR)}`);
  console.log(`Broken relative links: ${brokenRelativeList.length}; redirect stubs: ${stubRecords.length}; pages to download: ${pagesToDownload.length}`);
}

main();
