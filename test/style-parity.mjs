/**
 * Style parity: this plugin's switch must carry every declaration the shell's
 * own switch carries, value for value.
 *
 * This is the drift that shipped twice. First a hand-rolled copy missed
 * `corner-shape: round`, and the theme's global
 * `*,:before,:after{corner-shape:superellipse(1.5)}` turned the track into a
 * squircle. Then DSH 0.2.1 restyled the control and the copy went stale again —
 * `border-radius` became `999px`, the focus ring became the shell's token pair,
 * and the thumb gained an explicit OFF colour that this plugin was missing
 * entirely, so its thumb kept the ON colour while the switch sat off.
 *
 * Finding the reference is itself version-dependent: up to 0.1.7 it was
 * `@deepseek-ai/dsh-client-ui-primitives/lib/Switch.module.css`, and in 0.2.1 that
 * package no longer exists — the rules are compiled into the web frontend's CSS
 * with hashed class names. So rather than hardcoding a path, this scans every
 * bundled stylesheet for the switch rule and reads it wherever it lives.
 *
 * Run:  node test/style-parity.mjs [bundledPackagesDir]
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findBundledPackages } from './dsh-install.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const source = readFileSync(join(root, 'lib', 'client.js'), 'utf8');
const start = source.indexOf('const CSS = [');
const end = source.indexOf("].join('')", start);
if (start < 0 || end < 0) throw new Error('could not locate the CSS array in lib/client.js');
/** This plugin's stylesheet, whitespace removed so declaration text compares exactly. */
const mine = source.slice(start, end).replace(/\s+/gu, '');

/** Every `.css` file under the bundled packages. */
function stylesheets(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules') continue;
      out.push(...stylesheets(full));
    } else if (entry.isFile() && entry.name.endsWith('.css') && statSync(full).size < 64 * 1024 * 1024) {
      out.push(full);
    }
  }
  return out;
}

/** The stylesheet that defines the shell's switch, found by its shape. */
function shellStylesheet() {
  const packages = findBundledPackages(process.argv[2]);
  for (const file of stylesheets(packages)) {
    const text = readFileSync(file, 'utf8');
    if (/\._?switch[\w-]*\{[^}]*width:36px;height:20px/u.test(text)) return { file, text };
  }
  throw new Error(`could not find the shell's switch rule under ${packages}`);
}

/** Rewrite the shell's hashed class names onto this plugin's prefixed ones. */
function rename(selector) {
  return selector.replace(/\._?switch[\w-]*/gu, '.dshwst-switch').replace(/\._?thumb[\w-]*/gu, '.dshwst-thumb');
}

const { file, text } = shellStylesheet();

/**
 * The control's own rules: a bare class, optionally with an attribute state, a
 * pseudo-class, and at most one descendant class with its own attribute state.
 * This deliberately excludes unrelated rules that merely mention `switch`.
 */
const CONTROL = /^\._?(switch|thumb)[\w-]*(\[[^\]]*\])?(:[\w-]+)?(\s+\._?(switch|thumb)[\w-]*(\[[^\]]*\])?)?$/u;

const shipped = [];
for (const rule of text.matchAll(/([^{}]+)\{([^}]*)\}/gu)) {
  const selector = rule[1].split('*/').pop().trim();
  if (!CONTROL.test(selector)) continue;
  shipped.push({ selector: rename(selector), body: rule[2].trim() });
}

if (shipped.length === 0) throw new Error('found the shell switch rule but extracted no declarations — the selector shape changed');

let checked = 0;
const missing = [];
for (const { selector, body } of shipped) {
  for (const raw of body.split(';')) {
    const declaration = raw.trim();
    if (declaration === '') continue;
    checked += 1;
    if (!mine.includes(declaration.replace(/\s+/gu, ''))) missing.push(`${selector} { ${declaration} }`);
  }
}

const where = file.slice(file.indexOf('@deepseek-ai'));
console.log(`shell stylesheet        : ${where}`);
console.log(`switch rules compared   : ${shipped.length}`);
console.log(`declarations checked    : ${checked}`);
console.log(`missing from this plugin: ${missing.length}`);
for (const entry of missing) console.log(`   MISSING: ${entry}`);
if (missing.length > 0) {
  console.log('\nFAIL: the switch no longer matches the shell\'s own switch. Copy the shipped');
  console.log('declaration verbatim into the CSS array in lib/client.js.');
}
process.exitCode = missing.length === 0 ? 0 : 1;
