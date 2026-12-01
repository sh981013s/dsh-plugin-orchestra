#!/usr/bin/env node
/**
 * Repository self-check: everything here fails a public checkout if the bundle
 * shape drifts. No dependencies, runs on plain Node.
 *
 *   node scripts/check.mjs
 */

import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const failures = [];
const checks = [];

function check(name, condition, detail = '') {
	checks.push(name);
	if (!condition) failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
}

async function readText(relative) {
	return await readFile(join(ROOT, relative), 'utf8');
}

async function readJson(relative) {
	return JSON.parse(await readText(relative));
}

const pkg = await readJson('package.json');
check('package has a name', typeof pkg.name === 'string' && pkg.name.length > 0);
check('package is not private (publishable)', pkg.private !== true);
check('package is ESM', pkg.type === 'module');
check('bundle patch is declared', typeof pkg.dsh?.bundle?.patch === 'string', 'dsh.bundle.patch');
check('patch file is listed in files[]', (pkg.files ?? []).includes('cordis.patch.yml'));
check('skills are shipped in the package', (pkg.files ?? []).includes('skills'));

const patch = await readText('cordis.patch.yml');
check('patch inserts one row', /-\s*insert:/.test(patch) && /name:\s*'dsh-plugin-orchestra'/.test(patch));

const plugin = await import(pathToFileURL(join(ROOT, 'index.js')).href);
check('default export is apply()', typeof plugin.apply === 'function');
check('plugin name is set', typeof plugin.name === 'string' && plugin.name.length > 0);
check('declares service injection', Array.isArray(plugin.inject) && plugin.inject.includes('skills'));

const skill = await readText('skills/orchestra/SKILL.md');
check('skill has YAML front matter', skill.startsWith('---\n'));
check('skill name matches directory', /^name:\s*orchestra$/m.test(skill));
check('skill declares a description', /^description:\s*\S/m.test(skill));
check('skill body is substantial', skill.length > 4000, `${skill.length} bytes`);

for (const file of ['locale/en.json', 'locale/ko.json']) {
	const locale = await readJson(file);
	check(`${file} has meta.title`, typeof locale.meta?.title === 'string');
	check(`${file} has meta.description`, typeof locale.meta?.description === 'string');
	check(`${file} detail page exists`, (await stat(join(ROOT, locale.meta.detail))).isFile(), locale.meta.detail);
}

const icon = await readText('icon.svg');
check('icon is SVG', icon.includes('<svg'));
check('icon is under 256 KiB', Buffer.byteLength(icon) <= 256 * 1024);
check('LICENSE exists', (await readText('LICENSE')).includes('MIT License'));

const footer = checks.length - failures.length;
if (failures.length > 0) {
	console.error(`✗ ${failures.length}/${checks.length} checks failed`);
	for (const failure of failures) console.error(`  - ${failure}`);
	process.exit(1);
}
console.log(`✓ ${footer}/${checks.length} checks passed`);
