const P = require("node:path");
const r = require(P.join(__dirname, "baseline_hero.json"));
console.log("SHEET", r.geometry.width+"x"+r.geometry.height, "sizeOk", r.geometry.sizeOk, "gridOk", r.geometry.gridOk);
const t = r.totals;
console.log("COLORS", t.distinctColors, "SEMI", t.semiPixels, "semiRatio", t.semiRatioOfAll, "edgeCov", t.edgeMeanCoverage, "visible", t.visiblePixels);
console.log("BLOCK", JSON.stringify(r.gate.blockSummary));
for (const row of r.rows) {
  const s = row.frames.filter(f=>f.col>=1);
  console.log("ROW"+row.row, "bottom=", s.map(f=>f.bottomEdge).join(","));
  console.log("  footY=", s.map(f=>f.footY).join(","));
  console.log("  widths=", s.map(f=>f.width).join(","));
  console.log("  cx=", s.map(f=>f.centroidX).join(","));
  console.log("  spread bottom=", row.bottomSpread, "jitterY=", row.bboxJitterY, "jitterX=", row.bboxJitterX);
}
console.log("MIRROR", r.mirror.map(m=>m.col+":"+m.diffPixels).join(" "));
console.log("CHECKS");
for (const c of r.gate.checks) console.log(" ", c.status.toUpperCase().padEnd(5), c.id, "|", c.actual, "|", c.message||"");
