// Return positions in viewport pixels without mutating the media or layer order.
function computeCanvasFill(items, width, height) {
    if (!items.length || width <= 0 || height <= 0) return [];
    const margin = Math.min(28, Math.min(width, height) * 0.08);
    const innerWidth = width - margin * 2;
    const innerHeight = height - margin * 2;
    const gap = Math.min(12, Math.min(innerWidth, innerHeight) / (2 * Math.sqrt(items.length)));
    let best = null;

    for (const columns of [false, true]) {
        const span = columns ? innerHeight : innerWidth;
        const depth = columns ? innerWidth : innerHeight;
        const shapes = items.map(item => ({
            item,
            ratio: columns ? item.height / item.width : item.width / item.height,
        })).sort((a, b) => b.ratio - a.ratio || String(a.item.key).localeCompare(String(b.item.key)));
        const idealCount = Math.sqrt(shapes.reduce((sum, shape) => sum + shape.ratio, 0) * depth / span);
        const maxCount = Math.min(shapes.length, 32, Math.max(1, Math.floor(depth / Math.max(1, gap))));
        const counts = new Set([1, maxCount]);
        for (const multiplier of [0.5, 0.75, 1, 1.25, 1.5, 2]) {
            counts.add(Math.max(1, Math.min(maxCount, Math.round(idealCount * multiplier))));
        }
        for (const count of counts) {
            for (const strategy of ['balanced', 'area', 'similar']) {
                const strips = groupCanvasShapes(shapes, count, strategy);
                const candidate = fitCanvasStrips(strips, span, depth, gap, margin, columns);
                if (candidate && (!best || candidate.score > best.score)) best = candidate;
            }
        }
    }
    return best?.placements || [];
}

function groupCanvasShapes(shapes, count, strategy) {
    const strips = Array.from({ length: count }, () => []);
    if (strategy === 'similar') {
        // Similar shapes in a strip can have similar areas while sharing a height or width.
        shapes.forEach((shape, index) => strips[Math.floor(index * count / shapes.length)].push(shape));
        return strips;
    }
    const loads = strips.map(() => 0);
    for (const shape of shapes) {
        let lightest = 0;
        for (let index = 1; index < count; index++) {
            if (loads[index] < loads[lightest]) lightest = index;
        }
        strips[lightest].push(shape);
        loads[lightest] += strategy === 'area' ? Math.sqrt(shape.ratio) : shape.ratio;
    }
    return strips;
}

function fitCanvasStrips(strips, span, depth, gap, margin, columns) {
    const largestStrip = Math.max(...strips.map(strip => strip.length));
    const spacing = Math.min(gap, span / (2 * largestStrip));
    const room = depth - spacing * (strips.length - 1);
    const limits = strips.map(strip => {
        const sum = strip.reduce((total, shape) => total + shape.ratio, 0);
        return {
            sum,
            cap: (span - spacing * (strip.length - 1)) / sum,
            areaFactor: Math.sqrt(sum / strip.length),
        };
    });

    // Compare fully justified strips with strips sized for an equal average item area.
    let best = null;
    for (const fairness of [0, 0.5, 1]) {
        const caps = limits.map(limit => limit.cap);
        const desired = limits.map(limit => limit.cap ** (1 - fairness) / limit.areaFactor ** fairness);
        let low = 0;
        let high = Math.max(...caps.map((cap, index) => cap / desired[index]));
        for (let attempt = 0; attempt < 24; attempt++) {
            const scale = (low + high) / 2;
            const total = caps.reduce((sum, cap, index) => sum + Math.min(cap, scale * desired[index]), 0);
            if (total > room) high = scale;
            else low = scale;
        }
        const thicknesses = caps.map((cap, index) => Math.min(cap, low * desired[index]));
        const totalDepth = thicknesses.reduce((sum, size) => sum + size, 0) + spacing * (strips.length - 1);
        let alongDepth = margin + (depth - totalDepth) / 2;
        let area = 0;
        let rootArea = 0;
        const placements = [];
        strips.forEach((strip, index) => {
            const thickness = thicknesses[index];
            const length = thickness * limits[index].sum + spacing * (strip.length - 1);
            let alongSpan = margin + (span - length) / 2;
            for (const shape of strip) {
                const extent = thickness * shape.ratio;
                const itemArea = thickness * extent * (shape.item.areaRatio ?? 1);
                area += itemArea;
                rootArea += Math.sqrt(itemArea);
                placements.push({
                    item: shape.item,
                    x: columns ? alongDepth : alongSpan,
                    y: columns ? alongSpan : alongDepth,
                    width: columns ? thickness : extent,
                    height: columns ? extent : thickness,
                });
                alongSpan += extent + spacing;
            }
            alongDepth += thickness + spacing;
        });
        // Discount layouts where a few oversized items dominate the occupied area.
        const coverage = area / (span * depth);
        const evenness = rootArea ** 2 / (placements.length * area);
        const score = coverage * evenness ** 2;
        if (!best || score > best.score) best = { score, placements };
    }
    return best;
}
