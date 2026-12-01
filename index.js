/**
 * dsh-plugin-orchestra — plan-first orchestration for DeepSeek Harness.
 *
 * Three contributions, all host-side:
 *  1. a `orchestra` skill: which DSH delegation mechanism fits (single agent,
 *     workflow fan-out, parallel subagents, AgentTeams) and how to run
 *     plan → dispatch → verify → integrate without losing the plan;
 *  2. an optional one-paragraph bootstrap prompt section so the skill is found
 *     before a long task starts, not after;
 *  3. the `orchestra_ledger` tool: an append-only per-plan ledger on disk, so a
 *     compacted controller cannot re-dispatch finished work.
 *
 * Method adapted from superpowers (obra/superpowers, MIT); the mechanisms, the
 * review contracts and the ledger are the harness's own.
 */

import { mkdir, readFile, writeFile, appendFile } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const name = 'orchestra';
export const inject = ['skills', 'systemPrompt'];

/**
 * Configuration defaults. No schema export on purpose: this bundle is installed
 * as a link to its own directory, so a `zod` import would have to resolve from
 * outside the profile and would break activation. The row's `config` mapping is
 * still passed through to `apply` and merged over these defaults.
 */
const DEFAULTS = {
	skill: true,
	bootstrap: true,
	bootstrapOrder: 945,
	ledger: true,
	ledgerDir: '.dsh/orchestra',
};

function resolveOptions(config) {
	const input = config && typeof config === 'object' ? config : {};
	return {
		skill: input.skill ?? DEFAULTS.skill,
		bootstrap: input.bootstrap ?? DEFAULTS.bootstrap,
		bootstrapOrder: Number.isFinite(input.bootstrapOrder) ? input.bootstrapOrder : DEFAULTS.bootstrapOrder,
		ledger: input.ledger ?? DEFAULTS.ledger,
		ledgerDir: typeof input.ledgerDir === 'string' && input.ledgerDir ? input.ledgerDir : DEFAULTS.ledgerDir,
	};
}

const HERE = dirname(fileURLToPath(import.meta.url));

const SKILL_NAME = 'orchestra';
const SKILL_DESCRIPTION =
	'Plan-first orchestration for multi-step or multi-agent work on DeepSeek Harness. Use when a task needs more than a couple of dependent steps, splits across files/repos/items, or is big enough that a compacted context could lose the plan. Chooses between single-agent work, workflow fan-out, parallel subagents, and AgentTeams, then runs plan → dispatch → verify → integrate with a durable ledger.';

const SKILL_WHEN_TO_USE =
	'Multi-step builds, audits over many files, migrations, parallel investigation, durable multi-role work with review gates, or any task where you are about to ask "how should I split this?". Not for one-line fixes, pure questions, or single-file edits.';

const BOOTSTRAP = `Before a multi-step or multi-item task — more than a couple of dependent steps, more than one file/repo area, or work a compacted context could lose — load the \`orchestra\` skill with the skill tool and follow it. It picks the right delegation mechanism (inline, \`workflow\`, parallel \`subagent\`, \`agent_teams_*\`), keeps a durable ledger of finished tasks, and explains how to verify a child's claim before integrating it. Skip it for one-line fixes, pure questions, and anything you can finish in a single tool round; say which mode you picked when you do orchestrate.`;

const LEDGER_STATUSES = ['planned', 'running', 'done', 'failed', 'blocked'];

async function readSkillContent() {
	return await readFile(join(HERE, 'skills', SKILL_NAME, 'SKILL.md'), 'utf8');
}

/** Filesystem-safe plan slug; never escapes the ledger directory. */
function slugify(value) {
	const cleaned = String(value ?? 'default')
		.replace(/[^a-zA-Z0-9._-]+/g, '-')
		.replace(/^[-.]+|[-.]+$/g, '')
		.slice(0, 64);
	return cleaned || 'default';
}

/** One ledger line never splits: task/note cannot smuggle in the delimiter. */
function oneLine(value, max = 400) {
	return String(value ?? '')
		.replace(/[\r\n]+/g, ' ')
		.replace(/\|/g, '/')
		.trim()
		.slice(0, max);
}

function ledgerLine({ at, status, task, note }) {
	return `- ${at} | ${status} | ${oneLine(task, 120) || '(untitled)'} | ${oneLine(note, 600)}\n`;
}

function parseLedger(text) {
	const entries = [];
	for (const raw of text.split('\n')) {
		if (!raw.startsWith('- ')) continue;
		const parts = raw.slice(2).split(' | ');
		if (parts.length < 3) continue;
		const [at, status, task, note = ''] = parts;
		if (!LEDGER_STATUSES.includes(status)) continue;
		entries.push({ at: at.trim(), status, task: task.trim(), note: note.trim() });
	}
	return entries;
}

function summarize(entries) {
	const counts = Object.fromEntries(LEDGER_STATUSES.map((status) => [status, 0]));
	const latest = new Map();
	for (const entry of entries) {
		counts[entry.status] += 1;
		latest.delete(entry.task);
		latest.set(entry.task, entry);
	}
	const tasks = [...latest.values()];
	return {
		counts,
		tasks,
		open: tasks.filter((t) => t.status === 'planned' || t.status === 'running' || t.status === 'blocked'),
		failed: tasks.filter((t) => t.status === 'failed'),
		done: tasks.filter((t) => t.status === 'done'),
	};
}

function ledgerText({ file, entries, summary, tail }) {
	const counts = LEDGER_STATUSES.map((s) => `${s} ${summary.counts[s]}`).join(' · ');
	const head = `ledger ${file} — ${entries.length} event(s) · ${counts}`;
	const open = summary.open.length
		? ['', 'open:', ...summary.open.map((t) => `  ${t.status} ${t.task}${t.note ? ` — ${t.note}` : ''}`)].join('\n')
		: '';
	const recent = tail.length ? ['', 'recent:', ...tail.map((t) => `  ${t.at} ${t.status} ${t.task}${t.note ? ` — ${t.note}` : ''}`)].join('\n') : '';
	return `${head}${open}${recent}`;
}

function renderBlocks(text) {
	return [{ type: 'text', text: String(text ?? '') }];
}

/**
 * Resolve the ledger directory for this call: configured (absolute or
 * workspace-relative) and, when relative, rooted at the calling agent's
 * working directory so a ledger follows the session.
 */
async function resolveLedgerDir(ctx, configured, agent) {
	let root;
	const workingDirectory = ctx.get('workingDirectory');
	if (workingDirectory && agent) {
		try {
			const resolved = await workingDirectory.ensure?.(agent);
			if (typeof resolved === 'string' && resolved) root = resolved;
		} catch {
			/* fall through to process cwd */
		}
	}
	if (!root) root = process.cwd();
	return isAbsolute(configured) ? configured : join(root, configured);
}

const LEDGER_TOOL = {
	name: 'orchestra_ledger',
	description:
		'Append-only orchestration ledger for one plan, stored as markdown under the workspace `.dsh/orchestra/`. Write a line on every task state change and read it before resuming work, so a compacted or restarted context cannot re-dispatch tasks that are already finished.',
	parameters: {
		type: 'object',
		properties: {
			action: {
				type: 'string',
				enum: ['append', 'read', 'reset'],
				description: 'append one state change, read the latest status per task, or truncate a finished plan.',
			},
			plan: {
				type: 'string',
				description: 'Ledger slug (default "default"). One ledger per plan or epic.',
			},
			task: {
				type: 'string',
				description: 'Task id or short label, e.g. "T3 ledger tool". Required for append.',
			},
			status: {
				type: 'string',
				enum: LEDGER_STATUSES,
				description: 'New state for the task (default "running").',
			},
			note: {
				type: 'string',
				description: 'One line of evidence: command + exit code, or the file that now exists.',
			},
			limit: {
				type: 'integer',
				description: 'How many recent events read should return (default 20, max 200).',
			},
		},
		required: ['action'],
		additionalProperties: false,
	},
	output: {
		schema: {
			type: 'object',
			properties: {
				ok: { type: 'boolean' },
				action: { type: 'string' },
				file: { type: 'string' },
				counts: { type: 'object', additionalProperties: true },
				tasks: { type: 'array', items: { type: 'object', additionalProperties: true } },
				open: { type: 'array', items: { type: 'object', additionalProperties: true } },
				events: { type: 'integer' },
				text: { type: 'string' },
			},
			required: ['ok', 'action', 'file'],
			additionalProperties: true,
		},
		render(_args, value) {
			return renderBlocks(value && typeof value.text === 'string' ? value.text : JSON.stringify(value));
		},
	},
	async execute(args, exec) {
		const input = args && typeof args === 'object' ? args : {};
		const action = String(input.action ?? '');
		if (!['append', 'read', 'reset'].includes(action)) {
			throw new Error(`orchestra_ledger: unknown action "${action}" (expected append, read or reset)`);
		}
		if (action === 'append' && !String(input.task ?? '').trim()) {
			throw new Error('orchestra_ledger: append requires a task id');
		}
		const status = String(input.status ?? 'running');
		if (action === 'append' && !LEDGER_STATUSES.includes(status)) {
			throw new Error(`orchestra_ledger: unknown status "${status}" (expected ${LEDGER_STATUSES.join(', ')})`);
		}

		const configuredDir = typeof this?.ledgerDir === 'string' ? this.ledgerDir : '.dsh/orchestra';
		const dir = await resolveLedgerDir(exec?.ctx ?? null, configuredDir, exec?.agent);
		const plan = slugify(input.plan);
		const file = join(dir, `${plan}.md`);

		await mkdir(dir, { recursive: true });

		if (action === 'reset') {
			await writeFile(file, `# Orchestra ledger — ${plan}\n\n`, 'utf8');
			const text = `ledger ${file} — reset (0 events)`;
			return { ok: true, action, file, counts: summary0(), tasks: [], open: [], events: 0, text };
		}

		if (action === 'append') {
			const at = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
			const line = ledgerLine({ at, status, task: input.task, note: input.note });
			try {
				await readFile(file, 'utf8');
			} catch {
				await writeFile(file, `# Orchestra ledger — ${plan}\n\n`, 'utf8');
			}
			await appendFile(file, line, 'utf8');
		}

		const text = await readFile(file, 'utf8').catch(() => '');
		const entries = parseLedger(text);
		const summary = summarize(entries);
		const limit = Math.min(Math.max(Number.parseInt(String(input.limit ?? '20'), 10) || 20, 1), 200);
		const tail = entries.slice(-limit);
		return {
			ok: true,
			action,
			file,
			counts: summary.counts,
			tasks: summary.tasks,
			open: summary.open,
			events: entries.length,
			text: ledgerText({ file, entries, summary, tail }),
		};
	},
};

function summary0() {
	return Object.fromEntries(LEDGER_STATUSES.map((status) => [status, 0]));
}

export async function apply(ctx, config = {}) {
	const options = resolveOptions(config);

	if (options.skill) {
		let content;
		try {
			content = await readSkillContent();
		} catch (error) {
			const logger = typeof ctx.logger === 'function' ? ctx.logger : ctx.logger?.warn ? ctx.logger : undefined;
			if (logger?.warn) logger.warn(`orchestra: could not read bundled SKILL.md (${String(error)})`);
		}
		if (content) {
			ctx.effect(() =>
				ctx.skills.register({
					name: SKILL_NAME,
					description: SKILL_DESCRIPTION,
					whenToUse: SKILL_WHEN_TO_USE,
					content,
					source: 'custom',
					provider: 'orchestra',
					invocation: { modelInvocable: true, userInvocable: true },
					resourceBase: { kind: 'directory', path: join(HERE, 'skills', SKILL_NAME) },
					metadata: {
						title: 'Orchestra',
						adaptationOf: 'superpowers (obra/superpowers, MIT)',
						mechanisms: ['todo_write', 'workflow', 'subagent', 'subagent_fork', 'agent_teams_*', 'orchestra_ledger'],
					},
				}),
			);
		}
	}

	if (options.bootstrap) {
		ctx.effect(() =>
			ctx.systemPrompt.section({
				name: 'orchestra/bootstrap',
				order: options.bootstrapOrder,
				text: BOOTSTRAP,
			}),
		);
	}

	if (options.ledger) {
		const tools = ctx.get('tools');
		if (tools) {
			// The tool definition carries the configured directory; no shared closure.
			const bound = {
				...LEDGER_TOOL,
				execute: (args, exec) => LEDGER_TOOL.execute.call({ ledgerDir: options.ledgerDir }, args, { ...exec, ctx }),
			};
			ctx.effect(() => tools.register(bound));
		}
	}
}
