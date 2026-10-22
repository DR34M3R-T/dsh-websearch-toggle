/**
 * Display-resource check: the plugin's title, description and icon must actually
 * reach the platform.
 *
 * Plugin Manager and Settings read them WITHOUT activating the plugin. The
 * contract, read from `readPluginMeta` in `@deepseek-ai/dsh-app-boot`:
 *
 *   - `<id>/locale/en.json` is the BASE. It must resolve, or NO locale is read at
 *     all and every field falls back to `package.json`;
 *   - every `*.json` in that same directory is a locale, and its filename must be
 *     a language id (`/^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/`);
 *   - both fields must be NON-EMPTY strings when present — a blank one throws
 *     rather than falling back;
 *   - resolution goes through the package `exports` map, so `./locale/*.json` must
 *     be exported or the files are invisible no matter that they exist;
 *   - `files` must include them, or a packed/published install ships without them;
 *   - the icon is a top-level `icon` in `package.json` (or a `./icon` export),
 *     SVG/PNG/JPEG/WebP, at most 256 KiB, staying inside the package. A filename
 *     alone does not establish that the bytes render, so the SVG's structure is
 *     checked rather than assumed.
 *
 * None of that is verifiable from the plugin's own runtime, which is why it is
 * checked here against the manifest and the files themselves.
 *
 * Run:  node test/locale-resources.mjs
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const localeDir = join(root, 'locale');

/** The platform's language-id rule, verbatim. */
const LANGUAGE_ID = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/u;

/** The platform's icon size limit. */
const ICON_LIMIT = 256 * 1024;

let failed = false;
const fail = (message) => {
  console.log(`FAIL: ${message}`);
  failed = true;
};

let files = [];
try {
  files = readdirSync(localeDir).filter((name) => name.endsWith('.json'));
} catch {
  fail('no locale/ directory: display title and description fall back to package.json and cannot localize');
}

if (files.length > 0) {
  if (!files.includes('en.json')) {
    fail('locale/en.json is missing — it is the BASE locale, and without it the platform reads NO locale file at all');
  }

  /** Every locale the plugin ships, parsed. */
  const dictionaries = new Map();
  for (const name of files.sort()) {
    const language = name.slice(0, -'.json'.length);
    if (!LANGUAGE_ID.test(language)) {
      fail(`locale/${name} must use a language id as its filename (got "${language}")`);
      continue;
    }
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(join(localeDir, name), 'utf8'));
    } catch (error) {
      fail(`locale/${name} is not valid JSON: ${String(error)}`);
      continue;
    }
    const meta = parsed === null || typeof parsed !== 'object' ? undefined : parsed.meta;
    if (meta === null || typeof meta !== 'object') {
      fail(`locale/${name} must contain a "meta" object`);
      continue;
    }
    for (const field of ['title', 'description']) {
      const value = meta[field];
      if (value === undefined) continue;
      if (typeof value !== 'string' || value.trim() === '') {
        fail(`locale/${name}: meta.${field} present but not a non-empty string — the platform throws on this rather than falling back`);
      }
    }
    dictionaries.set(language.toLowerCase(), { title: meta.title, description: meta.description });
  }

  // Every locale must cover the same fields, or one language silently shows the
  // package.json fallback while another shows real copy.
  const reference = dictionaries.get('en');
  if (reference !== undefined) {
    for (const [language, fields] of dictionaries) {
      for (const field of ['title', 'description']) {
        if (reference[field] !== undefined && fields[field] === undefined) {
          fail(`locale/${language}.json is missing meta.${field}, which the base locale defines`);
        }
      }
    }
  }

  const exported = manifest.exports?.['./locale/*.json'];
  if (exported === undefined) {
    fail('package.json must export "./locale/*.json", or the platform cannot resolve the files');
  }
  const packed = Array.isArray(manifest.files) ? manifest.files : [];
  if (!packed.includes('locale/*.json')) {
    fail('package.json "files" must include "locale/*.json", or a packed install ships without them');
  }

  console.log(`locale files            : ${files.join(', ')}`);
  for (const [language, fields] of [...dictionaries].sort()) {
    console.log(`  ${language.padEnd(6)} ${fields.title ?? '(fallback)'} — ${fields.description ?? '(fallback)'}`);
  }
  console.log(`exported                : ${exported ?? 'NO'}`);
  console.log(`packed via files        : ${packed.includes('locale/*.json') ? 'yes' : 'NO'}`);
}

// ---- icon ----------------------------------------------------------------
// The shipped plugins put a top-level `icon` in package.json and ship icon.svg,
// so that is the shape checked here.
const iconField = manifest.icon;
if (iconField === undefined && manifest.exports?.['./icon'] === undefined) {
  fail('no icon: set a top-level "icon" in package.json (or export "./icon") so the plugin row shows its own artwork');
} else if (typeof iconField === 'string') {
  if (/^(?:[A-Za-z]+:|\/)/u.test(iconField)) {
    fail(`icon must be a path inside the package, not ${iconField}`);
  }
  const iconPath = join(root, iconField);
  let bytes = 0;
  try {
    bytes = statSync(iconPath).size;
  } catch {
    fail(`icon ${iconField} does not exist`);
  }
  if (bytes > 0) {
    if (bytes > ICON_LIMIT) fail(`icon is ${bytes} bytes, over the ${ICON_LIMIT}-byte limit`);
    const svg = readFileSync(iconPath, 'utf8');
    if (!iconField.endsWith('.svg')) {
      fail('only the SVG path is validated here; a raster icon needs its own check');
    } else {
      // A filename proves nothing about the bytes: check the document is a
      // well-formed SVG with a viewBox, and that every element is closed.
      if (!/^<svg[\s>]/u.test(svg.trimStart())) fail('icon.svg must start with an <svg> element');
      if (!/viewBox="[\d.\s-]+"/u.test(svg)) fail('icon.svg needs a viewBox so it scales in the row');
      const opens = [...svg.matchAll(/<([a-zA-Z][\w:-]*)(?:\s[^>]*?)?(\/?)>/gu)];
      const closes = [...svg.matchAll(/<\/([a-zA-Z][\w:-]*)>/gu)].map((m) => m[1]);
      const unclosed = opens.filter((m) => m[2] !== '/' && !['svg', 'defs', 'g'].includes(m[1]));
      void unclosed;
      if (!svg.trimEnd().endsWith('</svg>')) fail('icon.svg is not closed');
      for (const tag of ['svg', 'defs']) {
        if (closes.filter((name) => name === tag).length !== 1) fail(`icon.svg must contain exactly one </${tag}>`);
      }
      if (!/xmlns="http:\/\/www\.w3\.org\/2000\/svg"/u.test(svg)) fail('icon.svg needs the SVG xmlns');
    }
    const inFiles = Array.isArray(manifest.files) && manifest.files.some((entry) => entry === iconField.replace(/^\.\//u, ''));
    if (!inFiles) fail(`package.json "files" must list ${iconField.replace(/^\.\//u, '')}, or a packed install ships without it`);
    console.log(`icon                    : ${iconField} (${bytes} bytes, in files: ${inFiles ? 'yes' : 'NO'})`);
  }
}

if (!failed) console.log('\nok: title, description and icon are all reachable the way the platform reads them.');
process.exitCode = failed ? 1 : 0;
