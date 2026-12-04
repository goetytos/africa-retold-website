import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const pages = [
  join(root, 'index.html'),
  join(root, '404.html'),
  ...readdirSync(join(root, 'pages')).filter(name => name.endsWith('.html')).map(name => join(root, 'pages', name))
];
const failures = [];
const titles = new Map();
const descriptions = new Map();
const canonicalPages = new Map();

function fail(file, message) {
  failures.push(`${file.replace(`${root}/`, '')}: ${message}`);
}

for (const file of pages) {
  const html = readFileSync(file, 'utf8');
  const is404 = file.endsWith('/404.html');

  if (!/<title>[^<]+<\/title>/.test(html)) fail(file, 'missing title');
  if (!is404 && !/<meta name="description" content="[^"]+">/.test(html)) fail(file, 'missing meta description');
  if (!is404 && !/<link rel="canonical" href="https:\/\/africaretold\.co\.ke\/[^"]*">/.test(html)) fail(file, 'missing canonical URL');
  if (!is404 && (html.match(/<h1\b/g) || []).length !== 1) fail(file, 'must contain exactly one h1');
  if (/href="#"/.test(html)) fail(file, 'contains placeholder link');

  if (!is404) {
    const title = html.match(/<title>([^<]+)<\/title>/)?.[1];
    const description = html.match(/<meta name="description" content="([^"]+)">/)?.[1];
    const canonical = html.match(/<link rel="canonical" href="([^"]+)">/)?.[1];
    for (const [value, seen, label] of [[title, titles, 'title'], [description, descriptions, 'description'], [canonical, canonicalPages, 'canonical URL']]) {
      if (!value) continue;
      if (seen.has(value)) fail(file, `duplicate ${label} also used by ${seen.get(value).replace(`${root}/`, '')}`);
      else seen.set(value, file);
    }

    const nodes = [];
    for (const match of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
      try {
        const data = JSON.parse(match[1]);
        nodes.push(...(Array.isArray(data['@graph']) ? data['@graph'] : [data]));
      } catch (error) {
        fail(file, `invalid structured data: ${error.message}`);
      }
    }
    if (!nodes.some(node => node.url === canonical && ['WebPage', 'AboutPage', 'ContactPage', 'CollectionPage'].includes(node['@type']))) {
      fail(file, 'missing page structured data matching the canonical URL');
    }
    for (const breadcrumb of nodes.filter(node => node['@type'] === 'BreadcrumbList')) {
      if (breadcrumb.itemListElement?.at(-1)?.item !== canonical) fail(file, 'breadcrumb does not end at the canonical page');
    }
    if (file === join(root, 'index.html') && !nodes.some(node => node['@type'] === 'WebSite' && node.url === canonical && node.name && node.alternateName?.length)) {
      fail(file, 'missing website identity and alternate names');
    }
  }

  for (const match of html.matchAll(/<img\b[^>]*>/g)) {
    const tag = match[0];
    if (!/\balt="[^"]*"/.test(tag)) fail(file, `image missing alt: ${tag.slice(0, 100)}`);
    if (!/\bwidth="\d+"/.test(tag) || !/\bheight="\d+"/.test(tag)) fail(file, `image missing dimensions: ${tag.slice(0, 100)}`);
    if (!/\bloading="(?:lazy|eager)"/.test(tag)) fail(file, `image missing loading policy: ${tag.slice(0, 100)}`);
  }

  for (const match of html.matchAll(/<button\b[^>]*>/g)) {
    if (!/\btype="button"|\btype="submit"/.test(match[0])) fail(file, `button missing type: ${match[0]}`);
  }

  for (const match of html.matchAll(/(?:href|src|poster)="([^"]+)"/g)) {
    const reference = match[1];
    if (/^(?:https?:|mailto:|tel:|#)/.test(reference)) continue;
    const path = reference.split(/[?#]/)[0];
    if (path && !existsSync(resolve(dirname(file), path))) fail(file, `missing local resource: ${reference}`);
  }
}

for (const required of ['robots.txt', 'sitemap.xml', 'site.webmanifest', 'vercel.json', 'events.json']) {
  if (!existsSync(join(root, required))) failures.push(`missing required site file: ${required}`);
}

for (const jsonFile of ['events.json', 'site.webmanifest', 'vercel.json']) {
  try {
    JSON.parse(readFileSync(join(root, jsonFile), 'utf8'));
  } catch (error) {
    failures.push(`${jsonFile}: invalid JSON (${error.message})`);
  }
}

if (existsSync(join(root, 'sitemap.xml'))) {
  const sitemap = readFileSync(join(root, 'sitemap.xml'), 'utf8');
  const urls = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(match => match[1]);
  if (new Set(urls).size !== urls.length) fail(join(root, 'sitemap.xml'), 'duplicate URL');
  for (const [canonical, file] of canonicalPages) {
    if (!urls.includes(canonical)) fail(file, 'canonical URL is missing from the sitemap');
  }
  for (const url of urls) {
    if (!canonicalPages.has(url)) fail(join(root, 'sitemap.xml'), `URL has no matching canonical page: ${url}`);
  }
}

if (failures.length) {
  console.error(`Site health check failed with ${failures.length} issue(s):\n${failures.join('\n')}`);
  process.exit(1);
}

console.log(`Site health check passed for ${pages.length} HTML pages.`);
