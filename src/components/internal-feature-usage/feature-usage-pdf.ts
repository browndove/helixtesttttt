/**
 * Builds the "Feature usage" PDF export: the same report shown on screen — KPI strip, daily
 * activity chart, top-feature share, features by reach, opens per person, the Helix AI panel and
 * per-feature engagement depth — drawn with jsPDF (charts and bars are drawn natively, no images).
 * The model is assembled in FeatureUsageReport, where all the derived numbers already live.
 */

export type PdfKpi = { label: string; value: string; foot: string };
export type PdfTopFeature = { label: string; opens: number; pct: string; color: string | null };
export type PdfReachRow = {
    label: string;
    people: number;
    reachPct: number;
    opens: number;
    perPerson: number | null;
    sharePct: number | null;
    color: string;
};
export type PdfBar = { label: string; value: number; color: string };
export type PdfDepthRow = {
    label: string;
    color: string;
    medianOpens: number | null;
    topShare: number | null;
    repeatPct: number | null;
};
export type PdfStat = { label: string; value: string; sub?: string };

/** Everything FeatureUsageReport knows; the page adds the identity fields below. */
export type FeatureUsagePdfData = {
    kpis: PdfKpi[];
    daily: { day: string; users: number; minutes: number }[];
    avgDau: number;
    avgMinutes: number;
    totalOpens: number;
    usedCount: number;
    featureCount: number;
    topFeatures: PdfTopFeature[];
    peopleBase: number;
    reach: PdfReachRow[];
    opensPerPerson: PdfBar[];
    ask: { questions: number; people: number; perPerson: number; perDay: number; shareOfActive: string | null };
    depth: PdfDepthRow[] | null;
    overlapHeadline: PdfStat[] | null;
};

export type FeatureUsagePdfModel = FeatureUsagePdfData & {
    facilityName: string;
    periodLabel: string;
    dateFrom: string;
    dateTo: string;
};

type RGB = [number, number, number];

const INK: RGB = [20, 24, 31];
const MUTED: RGB = [108, 117, 128];
const FAINT: RGB = [140, 148, 160];
const LINE: RGB = [226, 231, 237];
const PANEL: RGB = [247, 249, 251];
const ACCENT: RGB = [31, 111, 235];
const ACCENT_SOFT: RGB = [224, 235, 253];

const fmtInt = (n: number) => (Number.isFinite(n) ? Math.round(n).toLocaleString() : '0');
const fmtOne = (n: number) =>
    Number.isFinite(n) ? (Math.round(n * 10) / 10).toLocaleString() : '0';

function fmtMinutes(n: number): string {
    if (!Number.isFinite(n) || n <= 0) return '0m';
    const total = Math.round(n);
    const h = Math.floor(total / 60);
    const m = total % 60;
    if (h === 0) return `${m}m`;
    return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

function hexToRgb(hex: string | null): RGB {
    if (!hex) return [160, 168, 178];
    const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
    if (!m) return [160, 168, 178];
    let h = m[1];
    if (h.length === 3) h = h.split('').map((c) => c + c).join('');
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

function dayShort(day: string): string {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(day);
    if (!m) return day;
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

/** Axis ticks from 0 to a round number ≥ max, about four steps (mirrors the on-screen chart). */
function axisTicks(max: number): number[] {
    const steps = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000, 10000];
    const raw = Math.max(max, 4) / 4;
    const step = steps.find((s) => s >= raw) ?? Math.ceil(raw);
    const top = Math.max(step, Math.ceil(max / step) * step);
    const out: number[] = [];
    for (let v = 0; v <= top + 1e-9; v += step) out.push(v);
    return out;
}

export async function buildFeatureUsagePdf(model: FeatureUsagePdfModel): Promise<void> {
    const { jsPDF } = await import('jspdf');
    const doc = new jsPDF({ unit: 'pt', format: 'a4' });
    const pageW = doc.internal.pageSize.getWidth();
    const pageH = doc.internal.pageSize.getHeight();
    const M = 40; // margin
    const W = pageW - M * 2; // content width
    const bottom = pageH - M - 22; // keep clear of the footer

    let y = M;

    const setFill = (c: RGB) => doc.setFillColor(c[0], c[1], c[2]);
    const setText = (c: RGB) => doc.setTextColor(c[0], c[1], c[2]);
    const setDraw = (c: RGB) => doc.setDrawColor(c[0], c[1], c[2]);

    /** Add a page if the next block of height h wouldn't fit. */
    const ensure = (h: number) => {
        if (y + h > bottom) {
            doc.addPage();
            y = M;
        }
    };

    const fit = (text: string, maxW: number) => {
        if (doc.getTextWidth(text) <= maxW) return text;
        let t = text;
        while (t.length > 1 && doc.getTextWidth(`${t}…`) > maxW) t = t.slice(0, -1);
        return `${t}…`;
    };

    const sectionTitle = (title: string, sub?: string) => {
        ensure(sub ? 40 : 30);
        setFill(ACCENT);
        doc.rect(M, y + 1, 3, 13, 'F');
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(12);
        setText(INK);
        doc.text(title, M + 10, y + 11);
        y += 16;
        if (sub) {
            doc.setFont('helvetica', 'normal');
            doc.setFontSize(9);
            setText(MUTED);
            doc.text(fit(sub, W - 10), M + 10, y + 7);
            y += 14;
        }
        y += 4;
    };

    /* ── Header ── */
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(19);
    setText(INK);
    doc.text('Feature usage', M, y + 8);
    y += 22;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10);
    setText(MUTED);
    doc.text([model.facilityName, model.periodLabel].filter(Boolean).join('   ·   '), M, y + 6);
    y += 14;
    setDraw(LINE);
    doc.setLineWidth(1);
    doc.line(M, y + 6, M + W, y + 6);
    y += 20;

    /* ── KPI strip (3 × 2) ── */
    {
        const cols = 3;
        const gap = 10;
        const cardW = (W - gap * (cols - 1)) / cols;
        const cardH = 54;
        const rowsN = Math.ceil(model.kpis.length / cols);
        ensure(rowsN * (cardH + gap));
        model.kpis.forEach((k, i) => {
            const cx = M + (i % cols) * (cardW + gap);
            const cy = y + Math.floor(i / cols) * (cardH + gap);
            setDraw(LINE);
            setFill(PANEL);
            doc.setLineWidth(1);
            doc.roundedRect(cx, cy, cardW, cardH, 5, 5, 'FD');
            doc.setFont('helvetica', 'normal');
            doc.setFontSize(7.5);
            setText(MUTED);
            doc.text(fit(k.label.toUpperCase(), cardW - 20), cx + 11, cy + 16);
            doc.setFont('helvetica', 'bold');
            doc.setFontSize(18);
            setText(INK);
            doc.text(k.value, cx + 11, cy + 36);
            doc.setFont('helvetica', 'normal');
            doc.setFontSize(7.5);
            setText(FAINT);
            doc.text(fit(k.foot, cardW - 20), cx + 11, cy + 48);
        });
        y += rowsN * (cardH + gap) + 6;
    }

    /* ── Daily activity chart ── */
    if (model.daily.length > 0) {
        sectionTitle(
            'Active users per day',
            `${fmtOne(model.avgDau)} average per day · ${fmtMinutes(model.avgMinutes)} in the app per person`,
        );
        const chartH = 150;
        ensure(chartH + 10);
        const plotL = M + 34;
        const plotR = M + W - 8;
        const plotT = y + 6;
        const plotB = y + chartH - 16;
        const plotW = plotR - plotL;
        const plotH = plotB - plotT;
        const values = model.daily.map((d) => d.users);
        const n = values.length;
        const ticks = axisTicks(Math.max(0, ...values, model.avgDau));
        const yMax = ticks[ticks.length - 1] || 1;
        const px = (i: number) => (n <= 1 ? plotL + plotW / 2 : plotL + (i / (n - 1)) * plotW);
        const py = (v: number) => plotB - (v / yMax) * plotH;

        // Gridlines + y labels
        doc.setFontSize(7.5);
        doc.setFont('helvetica', 'normal');
        ticks.forEach((t) => {
            const gy = py(t);
            setDraw(t === 0 ? LINE : [238, 241, 245]);
            doc.setLineWidth(t === 0 ? 1 : 0.5);
            doc.line(plotL, gy, plotR, gy);
            setText(FAINT);
            doc.text(fmtInt(t), plotL - 6, gy + 2.5, { align: 'right' });
        });

        // Area + line
        const pts: [number, number][] = values.map((v, i) => [px(i), py(v)]);
        if (n > 1) {
            const area: [number, number][] = [[pts[0][0], plotB], ...pts, [pts[n - 1][0], plotB]];
            const areaDeltas = area.slice(1).map((p, i) => [p[0] - area[i][0], p[1] - area[i][1]]);
            setFill(ACCENT_SOFT);
            doc.lines(areaDeltas, area[0][0], area[0][1], [1, 1], 'F', true);
            const lineDeltas = pts.slice(1).map((p, i) => [p[0] - pts[i][0], p[1] - pts[i][1]]);
            setDraw(ACCENT);
            doc.setLineWidth(1.4);
            doc.lines(lineDeltas, pts[0][0], pts[0][1], [1, 1], 'S', false);
        }

        // Average line (dashed)
        if (model.avgDau > 0 && n > 1) {
            const ay = py(model.avgDau);
            setDraw(FAINT);
            doc.setLineWidth(0.8);
            doc.setLineDashPattern([2, 2], 0);
            doc.line(plotL, ay, plotR, ay);
            doc.setLineDashPattern([], 0);
            setText(MUTED);
            doc.setFontSize(7);
            doc.text(`Average ${fmtOne(model.avgDau)}`, plotR, ay - 4, { align: 'right' });
        }

        // Peak marker
        if (n > 1) {
            const peak = values.indexOf(Math.max(...values));
            if (peak >= 0 && values[peak] > 0) {
                setFill(ACCENT);
                doc.circle(px(peak), py(values[peak]), 2.2, 'F');
                doc.setFont('helvetica', 'bold');
                doc.setFontSize(7.5);
                setText(INK);
                const anchor = peak === 0 ? 'left' : peak === n - 1 ? 'right' : 'center';
                doc.text(fmtInt(values[peak]), px(peak), py(values[peak]) - 5, { align: anchor });
            }
        }

        // X labels: first, last, and a few between
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7);
        setText(FAINT);
        const every = Math.max(1, Math.ceil((n - 1) / 6));
        model.daily.forEach((d, i) => {
            if ((n - 1 - i) % every !== 0) return;
            const anchor = i === 0 ? 'left' : i === n - 1 ? 'right' : 'center';
            doc.text(dayShort(d.day), px(i), plotB + 12, { align: anchor });
        });
        y += chartH + 8;
    }

    /* ── Top features (share of opens) ── */
    if (model.topFeatures.length > 0) {
        sectionTitle(
            'Top features',
            `Share of ${fmtInt(model.totalOpens)} opens across ${model.usedCount} of ${model.featureCount} features`,
        );
        const barH = 12;
        ensure(barH + 6 + model.topFeatures.length * 16);
        // Stacked share bar
        let bx = M + 10;
        const barW = W - 20;
        const totalVal = model.topFeatures.reduce((s, f) => s + f.opens, 0) || 1;
        model.topFeatures.forEach((f) => {
            const seg = (f.opens / totalVal) * barW;
            setFill(hexToRgb(f.color));
            doc.rect(bx, y, Math.max(0.5, seg), barH, 'F');
            bx += seg;
        });
        y += barH + 10;
        // Legend list
        doc.setFontSize(9);
        model.topFeatures.forEach((f) => {
            setFill(hexToRgb(f.color));
            doc.circle(M + 14, y - 2.5, 3, 'F');
            doc.setFont('helvetica', 'normal');
            setText(INK);
            doc.text(fit(f.label, W - 160), M + 24, y);
            doc.setFont('helvetica', 'normal');
            setText(MUTED);
            doc.text(fmtInt(f.opens), M + W - 70, y, { align: 'right' });
            doc.setFont('helvetica', 'bold');
            setText(INK);
            doc.text(f.pct, M + W, y, { align: 'right' });
            y += 16;
        });
        y += 6;
    }

    /* ── Features by reach (table) ── */
    if (model.reach.length > 0) {
        sectionTitle(
            'Features by reach',
            `People who used each feature, of ${fmtInt(model.peopleBase)} active this period`,
        );
        const rowH = 18;
        const cLabel = M + 8;
        const cPeople = M + W * 0.40;
        const reachBarW = W * 0.13;
        const barBaseX = M + W * 0.46;
        const cOpens = M + W * 0.76;
        const cPer = M + W * 0.89;
        const cShare = M + W - 4;

        const head = () => {
            setFill(INK);
            doc.rect(M, y, W, rowH, 'F');
            doc.setFont('helvetica', 'bold');
            doc.setFontSize(7.5);
            setText([255, 255, 255]);
            doc.text('FEATURE', cLabel, y + 12);
            doc.text('PEOPLE', cPeople, y + 12);
            doc.text('OPENS', cOpens, y + 12, { align: 'right' });
            doc.text('PER PERSON', cPer, y + 12, { align: 'right' });
            doc.text('SHARE', cShare, y + 12, { align: 'right' });
            y += rowH;
        };
        ensure(rowH * 2);
        head();
        model.reach.forEach((f, i) => {
            if (y + rowH > bottom) {
                doc.addPage();
                y = M;
                head();
            }
            if (i % 2 === 1) {
                setFill(PANEL);
                doc.rect(M, y, W, rowH, 'F');
            }
            setDraw(LINE);
            doc.setLineWidth(0.5);
            doc.line(M, y + rowH, M + W, y + rowH);
            const mid = y + 12;
            setFill(hexToRgb(f.color));
            doc.circle(cLabel + 2, mid - 2.5, 2.4, 'F');
            doc.setFont('helvetica', 'normal');
            doc.setFontSize(9);
            setText(f.opens <= 0 ? FAINT : INK);
            doc.text(fit(f.label, cPeople - cLabel - 24), cLabel + 9, mid);
            // People count + reach bar
            setText(INK);
            doc.text(fmtInt(f.people), cPeople, mid);
            setFill([237, 240, 244]);
            doc.rect(barBaseX, y + 6, reachBarW, 5, 'F');
            if (f.people > 0) {
                setFill(hexToRgb(f.color));
                doc.rect(barBaseX, y + 6, Math.max(1, (f.reachPct / 100) * reachBarW), 5, 'F');
            }
            setText(FAINT);
            doc.setFontSize(7.5);
            doc.text(`${Math.round(f.reachPct)}%`, barBaseX + reachBarW + 4, mid - 1);
            doc.setFontSize(9);
            setText(f.opens <= 0 ? FAINT : INK);
            doc.text(fmtInt(f.opens), cOpens, mid, { align: 'right' });
            doc.text(f.perPerson == null ? '–' : fmtOne(f.perPerson), cPer, mid, { align: 'right' });
            doc.text(
                f.sharePct == null ? '–' : f.sharePct < 1 ? '<1%' : `${Math.round(f.sharePct)}%`,
                cShare,
                mid,
                { align: 'right' },
            );
            y += rowH;
        });
        y += 10;
    }

    /* ── Opens per person (bars) ── */
    if (model.opensPerPerson.length > 0) {
        sectionTitle('Opens per person', 'How often each feature’s users open it');
        const rowH = 17;
        const maxVal = Math.max(1, ...model.opensPerPerson.map((b) => b.value));
        const barBaseX = M + W * 0.34;
        const barMaxW = W * 0.56;
        ensure(model.opensPerPerson.length * rowH + 6);
        model.opensPerPerson.forEach((b) => {
            const mid = y + 11;
            setFill(hexToRgb(b.color));
            doc.circle(M + 8, mid - 2.5, 2.4, 'F');
            doc.setFont('helvetica', 'normal');
            doc.setFontSize(9);
            setText(INK);
            doc.text(fit(b.label, barBaseX - M - 18), M + 15, mid);
            setFill([237, 240, 244]);
            doc.rect(barBaseX, y + 4, barMaxW, 7, 'F');
            setFill(hexToRgb(b.color));
            doc.rect(barBaseX, y + 4, Math.max(1, (b.value / maxVal) * barMaxW), 7, 'F');
            doc.setFont('helvetica', 'bold');
            doc.setFontSize(8.5);
            setText(INK);
            doc.text(fmtOne(b.value), barBaseX + barMaxW + 6, mid);
            y += rowH;
        });
        y += 8;
    }

    /* ── Helix AI assistant ── */
    {
        sectionTitle('Helix AI assistant', 'Questions staff asked Nexa this period');
        const stats: PdfStat[] = [
            { label: 'Questions', value: fmtInt(model.ask.questions) },
            {
                label: 'People who asked',
                value: fmtInt(model.ask.people),
                sub: model.ask.shareOfActive ? `${model.ask.shareOfActive} of active` : undefined,
            },
            { label: 'Per person', value: fmtOne(model.ask.perPerson) },
            { label: 'Per day', value: fmtOne(model.ask.perDay) },
        ];
        const cols = 4;
        const gap = 10;
        const cardW = (W - gap * (cols - 1)) / cols;
        const cardH = 48;
        ensure(cardH + 6);
        stats.forEach((s, i) => {
            const cx = M + i * (cardW + gap);
            setDraw(LINE);
            setFill(PANEL);
            doc.setLineWidth(1);
            doc.roundedRect(cx, y, cardW, cardH, 5, 5, 'FD');
            doc.setFont('helvetica', 'normal');
            doc.setFontSize(7.5);
            setText(MUTED);
            doc.text(fit(s.label.toUpperCase(), cardW - 16), cx + 10, y + 15);
            doc.setFont('helvetica', 'bold');
            doc.setFontSize(16);
            setText(INK);
            doc.text(s.value, cx + 10, y + 33);
            if (s.sub) {
                doc.setFont('helvetica', 'normal');
                doc.setFontSize(7);
                setText(FAINT);
                doc.text(fit(s.sub, cardW - 16), cx + 10, y + 43);
            }
        });
        y += cardH + 12;
    }

    /* ── Engagement depth (feature_overlap.by_feature) ── */
    if (model.depth && model.depth.length > 0) {
        sectionTitle('Engagement depth', 'How concentrated and sticky each feature’s use is');
        const rowH = 18;
        const cLabel = M + 8;
        const cMedian = M + W * 0.58;
        const cShare = M + W * 0.79;
        const cRepeat = M + W - 4;
        const head = () => {
            setFill(INK);
            doc.rect(M, y, W, rowH, 'F');
            doc.setFont('helvetica', 'bold');
            doc.setFontSize(7.5);
            setText([255, 255, 255]);
            doc.text('FEATURE', cLabel, y + 12);
            doc.text('MEDIAN OPENS/USER', cMedian, y + 12, { align: 'right' });
            doc.text('HEAVIEST SHARE', cShare, y + 12, { align: 'right' });
            doc.text('REPEAT (2+ DAYS)', cRepeat, y + 12, { align: 'right' });
            y += rowH;
        };
        ensure(rowH * 2);
        head();
        model.depth.forEach((f, i) => {
            if (y + rowH > bottom) {
                doc.addPage();
                y = M;
                head();
            }
            if (i % 2 === 1) {
                setFill(PANEL);
                doc.rect(M, y, W, rowH, 'F');
            }
            setDraw(LINE);
            doc.setLineWidth(0.5);
            doc.line(M, y + rowH, M + W, y + rowH);
            const mid = y + 12;
            setFill(hexToRgb(f.color));
            doc.circle(cLabel + 2, mid - 2.5, 2.4, 'F');
            doc.setFont('helvetica', 'normal');
            doc.setFontSize(9);
            setText(INK);
            doc.text(fit(f.label, cMedian - cLabel - 90), cLabel + 9, mid);
            doc.text(f.medianOpens == null ? '–' : fmtOne(f.medianOpens), cMedian, mid, { align: 'right' });
            // Heaviest share, flagged when concentrated (≥50%)
            const concentrated = f.topShare != null && f.topShare >= 50;
            setText(concentrated ? ([180, 83, 9] as RGB) : INK);
            doc.text(f.topShare == null ? '–' : `${Math.round(f.topShare)}%`, cShare, mid, { align: 'right' });
            setText(INK);
            doc.text(f.repeatPct == null ? '–' : `${Math.round(f.repeatPct)}%`, cRepeat, mid, { align: 'right' });
            y += rowH;
        });
        y += 8;
    }

    /* ── Footer on every page ── */
    const generated = `Generated ${new Date().toLocaleString(undefined, {
        day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
    })}`;
    const pages = doc.getNumberOfPages();
    for (let p = 1; p <= pages; p++) {
        doc.setPage(p);
        setDraw(LINE);
        doc.setLineWidth(0.5);
        doc.line(M, pageH - M - 2, M + W, pageH - M - 2);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7.5);
        setText(FAINT);
        doc.text(generated, M, pageH - M + 10);
        doc.text(`Feature usage · Page ${p} of ${pages}`, M + W, pageH - M + 10, { align: 'right' });
    }

    doc.save(`feature-usage-${model.dateFrom || 'from'}-${model.dateTo || 'to'}.pdf`);
}
