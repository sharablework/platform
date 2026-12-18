/**
 * Fast, zero-browser SVG visual dashboard renderer.
 *
 * Generates a crisp, self-contained SVG snapshot of a Sharable dashboard (KPI tiles, bar/line/area/pie/scatter
 * charts, and summary tables) in <5ms with zero headless browser or native dependency overhead.
 * Used both for signed snapshot endpoints and (when paired with an optional `svgToPng` rasterizer) for
 * private `slack_file` Work Object previews when a dashboard exceeds Block Kit chart limits or uses scatter plots.
 */

export interface SnapshotMetric {
	title: string;
	formattedValue: string;
	delta?: string;
	deltaTone?: 'positive' | 'negative' | 'neutral';
}

export interface SnapshotChart {
	title: string;
	chartType: 'bar' | 'line' | 'area' | 'pie' | 'donut' | 'scatter';
	categories: string[];
	series: { name: string; values: number[] }[];
}

export interface SnapshotTable {
	title: string;
	headers: string[];
	rows: string[][];
}

export interface DashboardSnapshotModel {
	appName: string;
	title: string;
	subtitle?: string;
	accentColor?: string;
	metrics: SnapshotMetric[];
	charts: SnapshotChart[];
	tables: SnapshotTable[];
}

const PALETTE = ['#2563eb', '#0d9488', '#d97706', '#7c3aed', '#e11d48', '#0284c7'];

function esc(s: string): string {
	return s
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;');
}

function trunc(s: string, max: number): string {
	return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
}

function formatAxisNum(n: number): string {
	const abs = Math.abs(n);
	if (abs >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
	if (abs >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
	return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

function renderBarOrLineChart(
	chart: SnapshotChart,
	x: number,
	y: number,
	w: number,
	h: number,
	accent: string,
): string {
	const padL = 52;
	const padR = 16;
	const padT = 34;
	const padB = 34;
	const plotW = w - padL - padR;
	const plotH = h - padT - padB;
	const cats = chart.categories.slice(0, 12);
	const allVals = chart.series.flatMap((s) => s.values.slice(0, cats.length));
	const minVal = Math.min(0, ...(allVals.length ? allVals : [0]));
	const maxVal = Math.max(1, ...(allVals.length ? allVals : [1]));
	const range = maxVal - minVal || 1;
	const yFor = (v: number) => y + padT + plotH - ((v - minVal) / range) * plotH;

	const parts: string[] = [
		`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="10" fill="#ffffff" stroke="#e2e8f0" />`,
		`<text x="${x + 14}" y="${y + 22}" font-size="13" font-weight="600" fill="#0f172a">${esc(trunc(chart.title, 44))}</text>`,
	];

	// Horizontal gridlines (3 ticks)
	for (let i = 0; i <= 2; i++) {
		const val = minVal + (range * i) / 2;
		const gy = yFor(val);
		parts.push(
			`<line x1="${x + padL}" y1="${gy.toFixed(1)}" x2="${x + w - padR}" y2="${gy.toFixed(1)}" stroke="#f1f5f9" />`,
			`<text x="${x + padL - 6}" y="${(gy + 4).toFixed(1)}" text-anchor="end" font-size="10" fill="#64748b">${esc(formatAxisNum(val))}</text>`,
		);
	}

	if (cats.length > 0 && chart.series.length > 0) {
		const slotW = plotW / cats.length;
		if (chart.chartType === 'bar') {
			const groupW = Math.min(slotW * 0.72, 48);
			const barW = Math.max(4, groupW / chart.series.length);
			const zeroY = yFor(0);
			chart.series.forEach((s, si) => {
				const color = si === 0 ? accent : PALETTE[si % PALETTE.length];
				cats.forEach((_, ci) => {
					const val = s.values[ci] ?? 0;
					const bx = x + padL + ci * slotW + (slotW - groupW) / 2 + si * barW;
					const vy = yFor(val);
					const bh = Math.max(1, Math.abs(zeroY - vy));
					const by = Math.min(zeroY, vy);
					parts.push(
						`<rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${Math.max(2, barW - 2).toFixed(1)}" height="${bh.toFixed(1)}" rx="3" fill="${color}" />`,
					);
				});
			});
		} else if (chart.chartType === 'scatter') {
			chart.series.forEach((s, si) => {
				const color = si === 0 ? accent : PALETTE[si % PALETTE.length];
				cats.forEach((_, ci) => {
					const cx = x + padL + ci * slotW + slotW / 2;
					const cy = yFor(s.values[ci] ?? 0);
					parts.push(
						`<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="4.5" fill="${color}" fill-opacity="0.85" />`,
					);
				});
			});
		} else {
			// line or area
			chart.series.forEach((s, si) => {
				const color = si === 0 ? accent : PALETTE[si % PALETTE.length];
				const pts = cats.map((_, ci) => {
					const px = x + padL + ci * slotW + slotW / 2;
					const py = yFor(s.values[ci] ?? 0);
					return `${px.toFixed(1)},${py.toFixed(1)}`;
				});
				if (chart.chartType === 'area' && pts.length >= 2) {
					const firstX = (x + padL + slotW / 2).toFixed(1);
					const lastX = (x + padL + (cats.length - 1) * slotW + slotW / 2).toFixed(1);
					const baseY = yFor(minVal).toFixed(1);
					parts.push(
						`<polygon points="${firstX},${baseY} ${pts.join(' ')} ${lastX},${baseY}" fill="${color}" fill-opacity="0.14" />`,
					);
				}
				parts.push(
					`<polyline fill="none" stroke="${color}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" points="${pts.join(' ')}" />`,
				);
			});
		}

		// X-axis labels
		const step = Math.max(1, Math.ceil(cats.length / 6));
		cats.forEach((cat, ci) => {
			if (ci % step !== 0 && ci !== cats.length - 1) return;
			const lx = x + padL + ci * slotW + slotW / 2;
			parts.push(
				`<text x="${lx.toFixed(1)}" y="${y + h - 12}" text-anchor="middle" font-size="10" fill="#64748b">${esc(trunc(cat, 10))}</text>`,
			);
		});
	}

	return parts.join('');
}

function renderPieChart(chart: SnapshotChart, x: number, y: number, w: number, h: number): string {
	const parts: string[] = [
		`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="10" fill="#ffffff" stroke="#e2e8f0" />`,
		`<text x="${x + 14}" y="${y + 22}" font-size="13" font-weight="600" fill="#0f172a">${esc(trunc(chart.title, 44))}</text>`,
	];
	const values = chart.series[0]?.values ?? [];
	const items = chart.categories
		.map((label, i) => ({ label, value: Math.max(0, values[i] ?? 0) }))
		.filter((d) => d.value > 0)
		.slice(0, 8);
	const total = items.reduce((a, b) => a + b.value, 0) || 1;
	const cx = x + 96;
	const cy = y + 32 + (h - 42) / 2;
	const r = Math.min(62, (h - 56) / 2);
	let angle = -Math.PI / 2;

	items.forEach((item, idx) => {
		const slice = (item.value / total) * Math.PI * 2;
		const x1 = cx + r * Math.cos(angle);
		const y1 = cy + r * Math.sin(angle);
		const x2 = cx + r * Math.cos(angle + slice);
		const y2 = cy + r * Math.sin(angle + slice);
		const large = slice > Math.PI ? 1 : 0;
		const color = PALETTE[idx % PALETTE.length];
		if (items.length === 1) {
			parts.push(`<circle cx="${cx}" cy="${cy}" r="${r}" fill="${color}" />`);
		} else {
			parts.push(
				`<path d="M ${cx} ${cy} L ${x1.toFixed(1)} ${y1.toFixed(1)} A ${r} ${r} 0 ${large} 1 ${x2.toFixed(1)} ${y2.toFixed(1)} Z" fill="${color}" />`,
			);
		}
		// Legend item
		const ly = y + 48 + idx * 18;
		if (ly < y + h - 10) {
			const pct = Math.round((item.value / total) * 100);
			parts.push(
				`<rect x="${x + 178}" y="${ly - 8}" width="10" height="10" rx="2" fill="${color}" />`,
				`<text x="${x + 194}" y="${ly + 1}" font-size="11" fill="#334155">${esc(trunc(item.label, 18))} (${pct}%)</text>`,
			);
		}
		angle += slice;
	});

	if (chart.chartType === 'donut') {
		parts.push(`<circle cx="${cx}" cy="${cy}" r="${(r * 0.54).toFixed(1)}" fill="#ffffff" />`);
	}

	return parts.join('');
}

/** Render a crisp, themed SVG snapshot of a Sharable dashboard. */
export function renderDashboardSvg(model: DashboardSnapshotModel): string {
	const width = 820;
	const pad = 20;
	const innerW = width - pad * 2;
	const accent = model.accentColor && /^#[0-9a-f]{3,8}$/i.test(model.accentColor) ? model.accentColor : PALETTE[0];
	let cursorY = pad;
	const body: string[] = [];

	// Header
	body.push(
		`<text x="${pad}" y="${cursorY + 14}" font-size="11" font-weight="600" fill="${accent}" letter-spacing="0.04em">${esc(model.appName.toUpperCase())}</text>`,
		`<text x="${pad}" y="${cursorY + 36}" font-size="20" font-weight="700" fill="#0f172a">${esc(trunc(model.title, 58))}</text>`,
	);
	cursorY += 46;
	if (model.subtitle) {
		body.push(
			`<text x="${pad}" y="${cursorY + 6}" font-size="12" fill="#64748b">${esc(trunc(model.subtitle, 96))}</text>`,
		);
		cursorY += 20;
	}
	cursorY += 8;

	// Metrics row (up to 4 tiles)
	const metrics = model.metrics.slice(0, 4);
	if (metrics.length > 0) {
		const gap = 12;
		const tileW = (innerW - gap * (metrics.length - 1)) / metrics.length;
		const tileH = 74;
		metrics.forEach((m, i) => {
			const tx = pad + i * (tileW + gap);
			const deltaColor = m.deltaTone === 'positive' ? '#15803d' : m.deltaTone === 'negative' ? '#b91c1c' : '#64748b';
			body.push(
				`<rect x="${tx.toFixed(1)}" y="${cursorY}" width="${tileW.toFixed(1)}" height="${tileH}" rx="10" fill="#ffffff" stroke="#e2e8f0" />`,
				`<text x="${(tx + 14).toFixed(1)}" y="${cursorY + 22}" font-size="11" font-weight="500" fill="#64748b">${esc(trunc(m.title, 22))}</text>`,
				`<text x="${(tx + 14).toFixed(1)}" y="${cursorY + 49}" font-size="21" font-weight="700" fill="#0f172a">${esc(trunc(m.formattedValue, 16))}</text>`,
			);
			if (m.delta) {
				body.push(
					`<text x="${(tx + 14).toFixed(1)}" y="${cursorY + 65}" font-size="11" font-weight="600" fill="${deltaColor}">${esc(trunc(m.delta, 24))}</text>`,
				);
			}
		});
		cursorY += tileH + 14;
	}

	// Charts (2 per row, up to 4 charts)
	const charts = model.charts.slice(0, 4);
	for (let i = 0; i < charts.length; i += 2) {
		const row = charts.slice(i, i + 2);
		const gap = 12;
		const chartW = row.length === 1 ? innerW : (innerW - gap) / 2;
		const chartH = 196;
		row.forEach((ch, ci) => {
			const cx = pad + ci * (chartW + gap);
			body.push(
				ch.chartType === 'pie' || ch.chartType === 'donut'
					? renderPieChart(ch, cx, cursorY, chartW, chartH)
					: renderBarOrLineChart(ch, cx, cursorY, chartW, chartH, accent),
			);
		});
		cursorY += chartH + 14;
	}

	// First summary table (up to 5 rows, 5 cols)
	const tbl = model.tables[0];
	if (tbl && tbl.headers.length > 0) {
		const cols = tbl.headers.slice(0, 5);
		const rows = tbl.rows.slice(0, 5);
		const rowH = 26;
		const tblH = 34 + rowH * (rows.length + 1) + 8;
		const colW = (innerW - 24) / cols.length;
		body.push(
			`<rect x="${pad}" y="${cursorY}" width="${innerW}" height="${tblH}" rx="10" fill="#ffffff" stroke="#e2e8f0" />`,
			`<text x="${pad + 14}" y="${cursorY + 22}" font-size="13" font-weight="600" fill="#0f172a">${esc(trunc(tbl.title, 60))}</text>`,
		);
		const headY = cursorY + 36;
		body.push(`<rect x="${pad + 1}" y="${headY}" width="${innerW - 2}" height="${rowH}" fill="#f8fafc" />`);
		cols.forEach((h, ci) => {
			body.push(
				`<text x="${(pad + 14 + ci * colW).toFixed(1)}" y="${headY + 17}" font-size="11" font-weight="600" fill="#475569">${esc(trunc(h, 18))}</text>`,
			);
		});
		rows.forEach((r, ri) => {
			const ry = headY + rowH * (ri + 1);
			body.push(`<line x1="${pad + 1}" y1="${ry}" x2="${pad + innerW - 1}" y2="${ry}" stroke="#f1f5f9" />`);
			cols.forEach((_, ci) => {
				body.push(
					`<text x="${(pad + 14 + ci * colW).toFixed(1)}" y="${ry + 17}" font-size="11" fill="#1e293b">${esc(trunc(r[ci] ?? '', 20))}</text>`,
				);
			});
		});
		cursorY += tblH + 12;
	}

	const height = Math.max(180, cursorY + 10);
	return [
		`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
		`<style>text { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }</style>`,
		`<rect width="${width}" height="${height}" rx="12" fill="#f8fafc" />`,
		body.join(''),
		'</svg>',
	].join('');
}
