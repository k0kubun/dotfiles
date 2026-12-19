// claude-look: make pi look like k0kubun's Claude Code CLI. Appearance only.
//
// What it changes (nothing here touches models, tools' behavior, prompts, or permissions):
//   - tool rows:    Claude Code's "● Read(path)", "● Bash(cmd)", "● Update(path)", "● Search(pattern: ...)"
//                   with a bold tool name, default-colored arguments and a grey/green/red dot; results
//                   under a grey "  ⎿  " in the default text color; Claude Code's collapsed summaries
//                   ("Read 40 lines", "Found 3 lines") and its green/red background diff bars
//   - spinner:      Claude Code's ✻ glyph spinner in Claude orange, with a "<Verb>ing…" message,
//                   on its own row above the input box instead of inside the box's top border
//   - input box:    "❯ " prompt in front of the first input line
//   - footer:       Claude Code statusline format "Model (thinking) | 39% (385,308/1,000,000)"
//                   plus a dim second line with cwd, branch, session name, cost and extension statuses
//
// Turn it off for one run with CLAUDE_LOOK=0, or delete this file.
// @ts-nocheck

import { pathToFileURL } from "node:url";
import { resolve as resolvePath } from "node:path";
import { CustomEditor } from "@earendil-works/pi-coding-agent";
import { getCapabilities, hyperlink, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

// Colors as Claude Code renders them in a 256-color tmux (from `tmux capture-pane -e`).
const ORANGE = "\x1b[38;5;174m"; // "claude" color; also the "-N" count in "Updated file +1 -1"
const GREY = "\x1b[38;5;246m";
const GREEN = "\x1b[38;5;114m";
const RED = "\x1b[38;5;211m";
const ADD_COUNT = "\x1b[38;5;72m"; // "+N" in "Updated file +1 -1"
const FG_RESET = "\x1b[39m";
const paint = (color: string, s: string) => `${color}${s}${FG_RESET}`;
const bold = (s: string) => `\x1b[1m${s}\x1b[22m`;
const dim = (s: string) => `\x1b[2m${s}\x1b[22m`;
// Claude Code's diff bars: added = fg 77 on bg 22 (changed words bg 28), removed = fg 167 on bg 52.
const DIFF = {
	"+": { bg: "\x1b[48;5;22m", sign: "\x1b[38;5;77m", word: "\x1b[48;5;28m" },
	"-": { bg: "\x1b[48;5;52m", sign: "\x1b[38;5;167m", word: "\x1b[48;5;131m" },
};
const DIFF_TEXT = "\x1b[38;5;231m";

const SPINNER = ["·", "✢", "✳", "✶", "✻", "✽", "✽", "✻", "✶", "✳", "✢", "·"];
const VERBS = [
	"Pondering", "Thinking", "Working", "Brewing", "Cooking", "Crafting", "Mulling", "Noodling",
	"Percolating", "Simmering", "Tinkering", "Wrangling", "Musing", "Churning", "Computing", "Forging",
	"Hatching", "Kneading", "Marinating", "Puzzling", "Ruminating", "Spelunking", "Synthesizing", "Whirring",
];

const ANSI_RE = /\x1b\[[0-9;]*m|\x1b\]8;[^\x07\x1b]*(?:\x07|\x1b\\)/g;
const strip = (s: string) => s.replace(ANSI_RE, "");
const blank = (s: string) => strip(s).trim() === "";
const EXPAND_KEY = "ctrl+o"; // pi's default app.tools.expand key, same as Claude Code

function trimBlank(lines: string[]): string[] {
	let a = 0;
	let b = lines.length;
	while (a < b && blank(lines[a])) a++;
	while (b > a && blank(lines[b - 1])) b--;
	return lines.slice(a, b);
}

function str(v: any): string {
	return typeof v === "string" ? v : v == null ? "" : String(v);
}

function shortPath(p: string): string {
	const home = process.env.HOME;
	return home && p.startsWith(home) ? `~${p.slice(home.length)}` : p;
}

function linkedPath(raw: string, cwd: string): string {
	const shown = shortPath(raw);
	if (!raw || !getCapabilities().hyperlinks) return shown;
	try {
		return hyperlink(shown, pathToFileURL(resolvePath(cwd ?? process.cwd(), raw)).href);
	} catch {
		return shown;
	}
}

function lineRange(offset: any, limit: any): string {
	const num = (v: any) => (typeof v === "string" && v.trim() !== "" ? Number(v) : v);
	if (offset == null && limit == null) return "";
	const start = offset == null ? 1 : num(offset);
	if (!Number.isFinite(start)) return "";
	if (limit == null) return `:${start}`;
	const n = num(limit);
	return Number.isFinite(n) ? `:${start}-${start + n - 1}` : "";
}

function textOf(result: any): string {
	return (result?.content ?? [])
		.filter((c: any) => c.type === "text")
		.map((c: any) => c.text ?? "")
		.join("\n");
}

// Lines of tool output, without pi's trailing notices such as "[Use offset=15 to continue]".
function countLines(text: string): number {
	const lines = text.replace(/\r/g, "").split("\n");
	while (lines.length && (lines[lines.length - 1].trim() === "" || /^\[.*\]$/.test(lines[lines.length - 1].trim()))) lines.pop();
	return lines.length;
}

const plural = (n: number, one: string, many = `${one}s`) => `${bold(String(n))} ${n === 1 ? one : many}`;

// Claude Code titles for pi's built-in tools: [name, argument text, optional grey suffix].
function ccTitle(toolName: string, args: any, cwd: string): [string, string, string] | undefined {
	const a = args ?? {};
	switch (toolName) {
		case "bash":
		case "powershell": {
			const suffix = a.timeout ? ` (timeout ${a.timeout}s)` : "";
			return [toolName === "bash" ? "Bash" : "PowerShell", str(a.command), suffix];
		}
		case "read": {
			const p = str(a.file_path ?? a.path);
			return ["Read", linkedPath(p, cwd) + lineRange(a.offset, a.limit), ""];
		}
		case "edit":
			return ["Update", linkedPath(str(a.file_path ?? a.path), cwd), ""];
		case "write":
			return ["Write", linkedPath(str(a.file_path ?? a.path), cwd), ""];
		case "grep":
		case "find": {
			const parts = [`pattern: ${JSON.stringify(str(a.pattern))}`];
			if (a.path) parts.push(`path: ${JSON.stringify(shortPath(str(a.path)))}`);
			if (a.glob) parts.push(`glob: ${JSON.stringify(str(a.glob))}`);
			if (a.limit != null) parts.push(`limit: ${a.limit}`);
			return ["Search", parts.join(", "), ""];
		}
		case "ls":
			return ["List", shortPath(str(a.path) || "."), ""];
	}
	return undefined;
}

function dot(context: any): string {
	if (context?.isError) return paint(RED, "●");
	if (context?.isPartial || context?.durationMs === undefined) return paint(GREY, "●");
	return paint(GREEN, "●");
}

// Puts `first` in front of the first line and `rest` in front of the others, after `pad` columns.
function prefixLines(lines: string[], first: string, rest: string, pad: number): string[] {
	const sp = " ".repeat(pad);
	return lines.map((l, i) => sp + (i === 0 ? first : rest) + l);
}

// ---- Claude Code diff ---------------------------------------------------------------------

function diffWords(oldS: string, newS: string): [string, string, string, string, string] {
	let p = 0;
	while (p < oldS.length && p < newS.length && oldS[p] === newS[p]) p++;
	let s = 0;
	while (s < oldS.length - p && s < newS.length - p && oldS[oldS.length - 1 - s] === newS[newS.length - 1 - s]) s++;
	return [oldS.slice(0, p), oldS.slice(p, oldS.length - s), newS.slice(p, newS.length - s), newS.slice(newS.length - s), ""];
}

// Renders pi's diff text ("+12 code", "-12 code", " 12 code", "    ...") as Claude Code draws it:
// " 12 +code" on a full-width green bar, " 12 -code" on red, context with a dim line number.
function ccDiff(diff: string, width: number): string[] {
	const rows = diff.replace(/\t/g, "   ").split("\n").map((line) => {
		const m = line.match(/^([+\- ])(\s*\d*) (.*)$/);
		return m ? { sign: m[1], num: m[2].trim(), text: m[3] } : { sign: "?", num: "", text: line };
	});
	const numW = Math.max(1, ...rows.map((r) => r.num.length));
	const out: string[] = [];
	for (let i = 0; i < rows.length; i++) {
		const r = rows[i];
		if (r.sign === "?") {
			if (r.text.trim()) out.push(dim(r.text));
			continue;
		}
		let body = r.text;
		// One removed line followed by one added line: highlight the changed middle part.
		const prev = rows[i - 1];
		const next = rows[i + 1];
		const pairNext = r.sign === "-" && next?.sign === "+" && prev?.sign !== "-" && rows[i + 2]?.sign !== "+";
		const pairPrev = r.sign === "+" && prev?.sign === "-" && rows[i - 2]?.sign !== "-" && next?.sign !== "+";
		if (pairNext || pairPrev) {
			const [head, oldMid, newMid, tail] = pairNext ? diffWords(r.text, next.text) : diffWords(prev.text, r.text);
			const mid = pairNext ? oldMid : newMid;
			const d = DIFF[r.sign];
			if (mid) body = `${head}${d.word}${mid}${d.bg}${tail}`;
		}
		const gutterW = numW + 3;
		const textW = Math.max(4, width - gutterW);
		const wrapped = body === "" ? [""] : wrapTextWithAnsi(body, textW);
		wrapped.forEach((piece, j) => {
			const num = j === 0 ? r.num.padStart(numW) : " ".repeat(numW);
			if (r.sign === " ") {
				out.push(`${dim(` ${num}`)}  ${piece}`);
			} else {
				const d = DIFF[r.sign];
				const padN = Math.max(0, textW - visibleWidth(piece));
				out.push(`${d.sign}${d.bg} ${num} ${r.sign}${DIFF_TEXT}${piece}${d.bg}${" ".repeat(padN)}\x1b[0m`);
			}
		});
	}
	return out;
}

function diffCounts(diff: string): [number, number] {
	let add = 0;
	let del = 0;
	for (const line of diff.split("\n")) {
		if (/^\+\s*\d/.test(line)) add++;
		else if (/^-\s*\d/.test(line)) del++;
	}
	return [add, del];
}

// ---- tool row components ------------------------------------------------------------------

// The call row: "● Name(args)" plus, for edit and write, a body under "⎿".
class CallRow {
	inner: any;
	toolName = "";
	args: any;
	context: any;
	invalidate(): void {
		this.inner?.invalidate?.();
	}
	render(width: number): string[] {
		const ctx = this.context ?? {};
		const pad = ctx.outputPad ?? 1;
		const w = Math.max(8, width - pad - 2);
		const title = ccTitle(this.toolName, this.args, ctx.cwd);
		const [name, argText, suffix] = title!;
		let head = wrapTextWithAnsi(`${bold(name)}(${argText})${suffix ? paint(GREY, suffix) : ""}`, w);
		if (!ctx.expanded && head.length > 3) {
			head = head.slice(0, 3);
			head[2] = `${truncateToWidth(head[2], w - 1)}…`;
		}
		const lines = prefixLines(head, `${dot(ctx)} `, "  ", pad);
		const body = this.body(Math.max(8, width - pad - 5));
		if (body.length) lines.push(...prefixLines(body, paint(GREY, "  ⎿  "), "     ", pad));
		return lines;
	}
	body(width: number): string[] {
		const ctx = this.context ?? {};
		if (this.toolName === "edit") {
			const preview = this.inner?.preview;
			if (!preview) return [];
			if ("error" in preview) {
				if (ctx.isError) return []; // the result row shows the error
				return wrapTextWithAnsi(paint(RED, preview.error), width);
			}
			const lines = ccDiff(preview.diff ?? "", width);
			if (!ctx.isPartial && ctx.durationMs !== undefined && !ctx.isError) {
				const [add, del] = diffCounts(preview.diff ?? "");
				const p = shortPath(str(this.args?.file_path ?? this.args?.path));
				lines.unshift(`Updated ${bold(p)} ${paint(ADD_COUNT, `+${add}`)} ${paint(ORANGE, `-${del}`)}`);
			}
			return lines;
		}
		if (this.toolName === "write") {
			// pi's write row: title line, blank line, content preview. Keep the preview.
			const inner: string[] = this.inner?.render?.(width) ?? [];
			const lines = trimBlank(inner.slice(1));
			if (!ctx.isPartial && ctx.durationMs !== undefined && !ctx.isError) {
				const n = countLines(str(this.args?.content));
				const p = shortPath(str(this.args?.file_path ?? this.args?.path));
				lines.unshift(`Wrote ${bold(String(n))} lines to ${bold(p)}`);
			}
			return lines;
		}
		return [];
	}
}

// The result row: "  ⎿  " in grey in front of the first line, output in the default color.
class ResultRow {
	inner: any;
	toolName = "";
	result: any;
	options: any;
	context: any;
	invalidate(): void {
		this.inner?.invalidate?.();
	}
	render(width: number): string[] {
		const ctx = this.context ?? {};
		const pad = ctx.outputPad ?? 1;
		const w = Math.max(8, width - pad - 5);
		const lines = trimBlank(this.lines(w));
		return prefixLines(lines, paint(GREY, "  ⎿  "), "     ", pad);
	}
	innerLines(width: number): string[] {
		return this.inner?.render?.(width) ?? [];
	}
	lines(width: number): string[] {
		const ctx = this.context ?? {};
		const expanded = this.options?.expanded;
		const partial = this.options?.isPartial;
		switch (this.toolName) {
			case "bash":
			case "powershell":
				return this.shellLines(width, partial);
			case "read": {
				if (ctx.isError) return this.errorLines(width);
				if (expanded) return this.innerLines(width);
				const extra = trimBlank(this.innerLines(width)); // image warnings
				const text = textOf(this.result);
				const images = (this.result?.content ?? []).filter((c: any) => c.type === "image").length;
				const summary = images && !text.trim() ? `Read ${plural(images, "image")}` : `Read ${plural(countLines(text), "line")}`;
				return [paint(GREY, summary), ...extra];
			}
			case "grep":
			case "find":
			case "ls": {
				if (ctx.isError) return this.errorLines(width);
				if (expanded) return this.innerLines(width);
				const all = trimBlank(this.innerLines(width));
				const warnings = all.filter((l) => /^\[.*\]$/.test(strip(l).trim()));
				const text = textOf(this.result).trim();
				const n = text ? countLines(text) : 0;
				const what =
					this.toolName === "grep" ? plural(n, "line") : this.toolName === "find" ? plural(n, "file") : plural(n, "path");
				const verb = this.toolName === "ls" ? "Listed" : "Found";
				return [paint(GREY, `${verb} ${what}${n ? ` (${EXPAND_KEY} to expand)` : ""}`), ...warnings];
			}
			case "edit":
			case "write": {
				if (ctx.isError) return this.errorLines(width);
				return this.innerLines(width);
			}
		}
		return this.innerLines(width);
	}
	errorLines(width: number): string[] {
		const text = textOf(this.result).trim() || strip(this.innerLines(width).join("\n")).trim();
		if (!text) return [];
		// The edit row already shows its preview error under the call.
		return text.split("\n").flatMap((l) => wrapTextWithAnsi(paint(RED, l), width));
	}
	shellLines(width: number, partial: boolean): string[] {
		const lines = trimBlank(this.innerLines(width));
		// pi's timer line is the last line: "Took 0.3s" (dropped, Claude Code has none) or
		// "Elapsed 4.2s" while running (Claude Code: "Running… (4.2s)").
		const last = lines.length ? strip(lines[lines.length - 1]).trim() : "";
		if (/^Took \d/.test(last)) lines.pop();
		else if (/^Elapsed \d/.test(last)) lines[lines.length - 1] = paint(GREY, `Running… (${last.slice(8)})`);
		// Claude Code puts "Error: Exit code N" in red above the output; pi ends the output with
		// "Command exited with code N" after a blank line.
		let exitLine: string | undefined;
		const out: string[] = [];
		for (const l of trimBlank(lines)) {
			const s = strip(l).trim();
			let m = s.match(/^\.\.\. \((\d+) earlier lines, (.+) to expand\)$/);
			if (m) {
				out.push(paint(GREY, `… +${m[1]} lines (${m[2]} to expand)`));
				continue;
			}
			if (s === "(no output)") {
				out.push(paint(GREY, "(No output)"));
				continue;
			}
			m = s.match(/^Command exited with code (\d+)$/);
			if (m) {
				exitLine = paint(RED, `Error: Exit code ${m[1]}`);
				while (out.length && blank(out[out.length - 1])) out.pop();
				continue;
			}
			out.push(l);
		}
		if (exitLine) out.unshift(exitLine);
		if (!out.length && !partial) out.push(paint(GREY, "(No output)"));
		return out;
	}
}

// Fallback for tools without a Claude Code title (extension and MCP tools): pi's own row with a
// dot in front and results under "⎿". Leading blank lines are dropped so "⎿" lands on text.
class Prefixed {
	constructor(
		public inner: any,
		public first: () => string,
		public rest: string,
		public pad = 0,
		public innerShell = false,
	) {}
	render(width: number): string[] {
		const pw = visibleWidth(this.rest);
		const lines = trimBlank(this.inner?.render(Math.max(1, width - pw - (this.innerShell ? 0 : this.pad))) ?? []);
		if (!lines.length) return lines;
		if (!this.innerShell) return prefixLines(lines, this.first(), this.rest, this.pad);
		// The inner renderer draws its own padding: put the prefix after it.
		const lead = new RegExp(`^((?:\\x1b\\[[0-9;]*m)* {${this.pad}})`);
		return lines.map((line, i) => {
			const prefix = i === 0 ? this.first() : this.rest;
			const m = this.pad > 0 ? lead.exec(line) : null;
			if (m) return m[1] + prefix + line.slice(m[1].length);
			return prefix + line;
		});
	}
	invalidate(): void {
		this.inner?.invalidate?.();
	}
}

// Give the inner renderer its own previous component back, so renderers that reuse
// context.lastComponent keep working.
function innerContext(context: any) {
	const ctx = Object.create(context);
	const last = context?.lastComponent;
	const inner = last instanceof Prefixed || last instanceof CallRow || last instanceof ResultRow ? last.inner : last;
	Object.defineProperty(ctx, "lastComponent", { value: inner });
	return ctx;
}

function reusePrefixed(context: any, inner: any, first: () => string, rest: string, pad: number, innerShell: boolean) {
	const last = context?.lastComponent;
	if (last instanceof Prefixed) {
		Object.assign(last, { inner, first, rest, pad, innerShell });
		return last;
	}
	return new Prefixed(inner, first, rest, pad, innerShell);
}

function fmtInt(n: number): string {
	return Math.round(n).toLocaleString("en-US");
}

function fmtCwd(cwd: string): string {
	const home = process.env.HOME;
	return home && cwd.startsWith(home) ? `~${cwd.slice(home.length)}` : cwd;
}

const CC_TOOLS = new Set(["bash", "powershell", "read", "edit", "write", "grep", "find", "ls"]);

export default function (pi: any) {
	if (process.env.CLAUDE_LOOK === "0") return;

	// --- tool rows -------------------------------------------------------------------------
	// Every row draws its own shell ("self"): no padded box around it, so rows sit one blank
	// line apart as in Claude Code. pi's own renderers still run for their state (timers, edit
	// previews, ctrl+o expand); their output is restyled, never the tool itself.
	pi.registerToolRenderer((toolName: string, next: () => any) => {
		const base = next() ?? {};
		const innerShell = base.renderShell === "self";
		const known = CC_TOOLS.has(toolName);
		return {
			...base,
			renderShell: "self",
			renderCall(args: any, theme: any, context: any) {
				let inner;
				try {
					inner = base.renderCall?.(args, theme, innerContext(context));
				} catch {
					inner = undefined;
				}
				if (known) {
					const row = context?.lastComponent instanceof CallRow ? context.lastComponent : new CallRow();
					Object.assign(row, { inner, toolName, args, context });
					return row;
				}
				if (!inner) inner = { render: () => [theme.bold(toolName)], invalidate() {} };
				return reusePrefixed(context, inner, () => `${dot(context)} `, "  ", context?.outputPad ?? 1, innerShell);
			},
			renderResult: base.renderResult
				? (result: any, options: any, theme: any, context: any) => {
						const inner = base.renderResult(result, options, theme, innerContext(context));
						if (known) {
							const row = context?.lastComponent instanceof ResultRow ? context.lastComponent : new ResultRow();
							Object.assign(row, { inner, toolName, result, options, context });
							return row;
						}
						return reusePrefixed(context, inner, () => paint(GREY, "  ⎿  "), "     ", context?.outputPad ?? 1, innerShell);
					}
				: undefined,
		};
	});

	pi.on("session_start", (_event: any, ctx: any) => {
		if (!ctx.hasUI) return;
		const settings = pi.getSettings?.() ?? {};

		// --- spinner and working message ---------------------------------------------------
		ctx.ui.setWorkingIndicator({ frames: SPINNER.map((f) => paint(ORANGE, f)), intervalMs: 120 });

		// --- input box ---------------------------------------------------------------------
		class ClaudeEditor extends CustomEditor {
			render(width: number): string[] {
				const lines: string[] = super.render(Math.max(4, width - 2));
				if (lines.length < 2) return lines;
				const visible = (this as any).renderedVisibleLineCount ?? lines.length - 2;
				const scrolled = ((this as any).scrollOffset ?? 0) > 0;
				const border = (s: string) => (this as any).borderColor?.(s) ?? s;
				return lines.map((line, i) => {
					if (i === 0 || i === visible + 1) return line + border("──");
					if (i === 1 && !scrolled) return paint(GREY, "❯ ") + line;
					return `  ${line}`;
				});
			}
			handleMouse(event: any) {
				return super.handleMouse?.({ ...event, x: Math.max(0, event.x - 2), width: Math.max(4, event.width - 2) });
			}
		}
		ctx.ui.setEditorComponent(
			(tui: any, theme: any, keybindings: any) =>
				new ClaudeEditor(tui, theme, keybindings, {
					paddingX: settings.editorPaddingX ?? 0,
					autocompleteMaxVisible: settings.autocompleteMaxVisible ?? 5,
				}),
		);

		// --- footer ------------------------------------------------------------------------
		ctx.ui.setFooter((tui: any, theme: any, footerData: any) => {
			const unsub = footerData.onBranchChange?.(() => tui.requestRender());
			return {
				dispose: unsub,
				invalidate() {},
				render(width: number): string[] {
					const model = ctx.model?.name || ctx.model?.id || "no model";
					const thinking = pi.getThinkingLevel?.();
					let line1 = thinking && thinking !== "off" ? `${model} (${thinking})` : model;
					const usage = ctx.getContextUsage?.();
					const window = usage?.contextWindow ?? ctx.model?.contextWindow;
					if (usage && usage.tokens != null && window) {
						const pct = usage.percent ?? (usage.tokens / window) * 100;
						line1 += ` | ${Math.round(pct)}% (${fmtInt(usage.tokens)}/${fmtInt(window)})`;
					}

					let cost = 0;
					for (const e of ctx.sessionManager?.getBranch?.() ?? []) {
						if (e.type === "message" && e.message?.role === "assistant") cost += e.message.usage?.cost?.total ?? 0;
					}
					const parts = [fmtCwd(ctx.cwd ?? process.cwd())];
					const branch = footerData.getGitBranch?.();
					if (branch) parts[0] += ` (${branch})`;
					const name = pi.getSessionName?.();
					if (name) parts.push(name);
					if (cost > 0) parts.push(`$${cost.toFixed(2)}`);
					for (const s of footerData.getExtensionStatuses?.()?.values?.() ?? []) {
						if (s) parts.push(String(s));
					}

					return [
						truncateToWidth(`  ${theme.fg("muted", line1)}`, width),
						truncateToWidth(`  ${theme.fg("dim", parts.join(" · "))}`, width),
					];
				},
			};
		});
	});

	// A fresh Claude-style verb for every prompt.
	pi.on("agent_start", (_event: any, ctx: any) => {
		if (!ctx.hasUI) return;
		const verb = VERBS[Math.floor(Math.random() * VERBS.length)];
		ctx.ui.setWorkingMessage(paint(ORANGE, `${verb}…`));
	});
}
