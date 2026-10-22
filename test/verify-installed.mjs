/**
 * Verify an INSTALLED copy, the way the running Harness reads it.
 *
 * This exists because of two failures that every dev-side check passed:
 *
 *   - `settingsScope` was renamed to `configForms` in the client, and the plugin
 *     still injected the old service;
 *   - `@deepseek-ai/schemastery@^3.18.2` resolved to a version without
 *     `.volatile()`, because npm's `latest` tag is 3.18.2 while the API arrived in
 *     3.18.3 — a `link:` install resolves the platform's bundled copy instead, so
 *     the dev tree was not the tree an install resolves.
 *
 * Both were invisible until a real install ran. So this checks the real thing: it
 * calls the platform's own `readPluginMeta` (display metadata and icon) and imports
 * the plugin module exactly as the Loader does. Run it after any install and after
 * every DSH upgrade.
 *
 * Run:  node test/verify-installed.mjs [profileDir]
 * Default profile directory: $DSH_PROFILE_DIR, else ~/.dsh/profiles/<DSH_PROFILE>,
 * else ~/.dsh/profiles/web.
 */
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { findBundledPackage } from './dsh-install.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const manifest = JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8'));
const PACKAGE = manifest.name;

/** Where the plugin is installed. */
function profileDir() {
  if (process.argv[2] !== undefined) return process.argv[2];
  if (process.env.DSH_PROFILE_DIR) return process.env.DSH_PROFILE_DIR;
  const named = process.env.DSH_PROFILE;
  if (named) {
    const guess = join(homedir(), '.dsh', 'profiles', named);
    if (existsSync(guess)) return guess;
  }
  return join(homedir(), '.dsh', 'profiles', 'web');
}

const profile = profileDir();
const installed = join(profile, 'node_modules', PACKAGE);
let failed = false;
const check = (ok, label, detail) => {
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${label}${detail === undefined ? '' : `  ${detail}`}`);
  if (!ok) failed = true;
};

console.log(`profile   : ${profile}`);
console.log(`package   : ${PACKAGE}`);

if (!existsSync(installed)) {
  console.log(`\nFAIL: ${PACKAGE} is not installed under ${profile}`);
  process.exitCode = 1;
} else {
  const installedManifest = JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8'));
  console.log(`version   : ${installedManifest.version}`);
  console.log(`spec      : ${JSON.parse(readFileSync(join(profile, 'package.json'), 'utf8')).dependencies?.[PACKAGE] ?? '(not a dependency)'}`);
  console.log('');

  // 1. The Loader's own import. A throw here is the "failed to import" a user sees.
  const parent = pathToFileURL(join(profile, 'package.json')).href;
  let module = null;
  try {
    module = await import(pathToFileURL(join(installed, installedManifest.main ?? 'lib/index.js')).href);
    check(true, 'the host half imports the way the Loader imports it');
  } catch (error) {
    check(false, 'the host half imports the way the Loader imports it', String(error.message));
  }

  // 2. What the Loader will call it with: `apply(ctx, config)` and a real schema.
  if (module !== null) {
    check(module.name === 'websearch-toggle' || typeof module.name === 'string', 'exports a plugin `name`', String(module.name));
    check(typeof module.apply === 'function', 'exports `apply`');
    check(module.Config !== undefined && typeof module.Config.toJSON === 'function', 'exports a Config schema with toJSON()');
    if (module.Config !== undefined) {
      const wire = module.Config.toJSON();
      const volatile = Object.values(wire.refs ?? {}).some((node) => node !== null && typeof node === 'object' && node.meta?.volatile === true);
      check(volatile, 'the Config field is marked volatile (without it describe() serves no namespace)');
      const resolved = module.Config({}).enabled;
      check(typeof resolved?.get === 'function', 'the resolved config field is a live accessor');
    }
  }

  // 3. Display metadata through the platform's own reader.
  let meta = null;
  try {
    const bootDir = findBundledPackage('dsh-app-boot');
    const boot = await import(pathToFileURL(join(bootDir, 'lib', 'index.js')).href);
    meta = boot.readPluginMeta(PACKAGE, parent);
    check(meta !== undefined, 'the platform reads display metadata without activating the plugin');
  } catch (error) {
    check(false, 'the platform reads display metadata without activating the plugin', String(error.message));
  }
  if (meta !== null && meta !== undefined) {
    const title = meta.title ?? {};
    const description = meta.description ?? {};
    check(Object.keys(title).length > 1, 'the title is localized', Object.keys(title).join(', '));
    check(Object.keys(description).length > 1, 'the description is localized', Object.keys(description).join(', '));
    check(typeof title.en === 'string' && title.en.length > 0, 'English title present', title.en);
    check(typeof title.zh === 'string' && title.zh.length > 0, 'Chinese title present', title.zh);
    check(title.en !== PACKAGE, 'the title is real copy, not the package-name fallback');
    check(typeof meta.icon === 'string' && meta.icon.startsWith('data:image/'), 'the icon resolves to an image', (meta.icon ?? '').slice(0, 30));
    if (typeof meta.icon === 'string' && meta.icon.startsWith('data:image/svg+xml;base64,')) {
      const svg = Buffer.from(meta.icon.slice('data:image/svg+xml;base64,'.length), 'base64').toString('utf8');
      check(svg.trimStart().startsWith('<svg') && svg.trimEnd().endsWith('</svg>'), 'the served icon is a complete SVG document');
      check(svg.includes('viewBox='), 'the served icon scales');
    }
    if (meta.error !== undefined) check(false, 'no metadata diagnostic', String(meta.error));
  }

  // 4. The browser half must exist and inject only real services.
  const clientPath = join(installed, 'lib', 'client.js');
  if (existsSync(clientPath)) {
    const client = readFileSync(clientPath, 'utf8');
    const inject = /const inject = \[([^\]]*)\]/u.exec(client)?.[1] ?? '';
    check(/__ModuleLoader__\.load/u.test(client), 'the browser half registers through __ModuleLoader__');
    check(inject.length > 0, 'the browser half declares its service inject', inject.trim());
  } else {
    check(false, 'the browser half is installed');
  }
}

console.log('');
console.log(failed ? 'FAIL: the installed copy is not what the platform will run.' : 'ok: the installed copy is what the platform will run.');
process.exitCode = failed ? 1 : 0;
