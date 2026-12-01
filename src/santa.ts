/**
 * Santa's sleigh, drawn in code: no emoji. A sleigh with Santa, two reindeer (the lead one has a
 * glowing red nose), and a trail of golden sparkles. Ported from the original Xmas snow overlay.
 */

type Ctx = CanvasRenderingContext2D;

function deer(ctx: Ctx, x: number, y: number, s: number, ph: number, nose: boolean): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(s, s);
  ctx.lineCap = "round";
  ctx.strokeStyle = "#5a3a1e";
  ctx.lineWidth = 3;
  for (const [lx, off] of [[-14, 0], [-8, Math.PI], [10, Math.PI / 2], [16, Math.PI * 1.5]] as const) {
    const a = Math.sin(ph + off) * 0.7;
    ctx.beginPath();
    ctx.moveTo(lx, 6);
    ctx.lineTo(lx + Math.sin(a) * 14, 6 + Math.cos(a) * 14);
    ctx.stroke();
  }
  ctx.fillStyle = "#8b5a2b";
  ctx.beginPath(); ctx.ellipse(0, 0, 22, 11, 0, 0, 6.28); ctx.fill();
  ctx.beginPath(); ctx.ellipse(22, -8, 6, 10, 0.5, 0, 6.28); ctx.fill();
  ctx.beginPath(); ctx.ellipse(30, -15, 8, 5.5, 0.3, 0, 6.28); ctx.fill();
  ctx.strokeStyle = "#d9c3a0";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(28, -19); ctx.lineTo(26, -30); ctx.moveTo(26, -27); ctx.lineTo(21, -31);
  ctx.moveTo(28, -19); ctx.lineTo(33, -29); ctx.moveTo(32, -26); ctx.lineTo(37, -28);
  ctx.stroke();
  ctx.fillStyle = nose ? "#ff2a2a" : "#3a2410";
  if (nose) {
    ctx.shadowColor = "#ff4040";
    ctx.shadowBlur = 10;
  }
  ctx.beginPath(); ctx.arc(37, -14, nose ? 3 : 2, 0, 6.28); ctx.fill();
  ctx.restore();
}

function sleigh(ctx: Ctx, x: number, y: number, s: number): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(s, s);
  ctx.lineCap = "round";
  ctx.strokeStyle = "#d4a017";
  ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(-34, 24); ctx.lineTo(30, 24); ctx.quadraticCurveTo(44, 24, 40, 10); ctx.stroke();
  ctx.fillStyle = "#c0392b";
  ctx.beginPath();
  ctx.moveTo(-32, -6); ctx.lineTo(30, -6); ctx.quadraticCurveTo(38, -8, 42, -18); ctx.lineTo(36, 12);
  ctx.quadraticCurveTo(0, 24, -30, 12); ctx.closePath(); ctx.fill();
  ctx.strokeStyle = "#f1c40f";
  ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(-30, 2); ctx.quadraticCurveTo(0, 12, 34, 2); ctx.stroke();
  ctx.fillStyle = "#7b4a2a"; ctx.beginPath(); ctx.ellipse(-22, -12, 12, 14, 0, 0, 6.28); ctx.fill();
  ctx.fillStyle = "#e02b2b"; ctx.beginPath(); ctx.arc(6, -12, 11, 0, 6.28); ctx.fill();
  ctx.fillStyle = "#f5cba7"; ctx.beginPath(); ctx.arc(9, -26, 6, 0, 6.28); ctx.fill();
  ctx.fillStyle = "#fff"; ctx.beginPath(); ctx.arc(10, -23, 6, 0, Math.PI); ctx.fill();
  ctx.fillStyle = "#e02b2b"; ctx.beginPath(); ctx.moveTo(3, -29); ctx.lineTo(16, -29); ctx.lineTo(2, -44); ctx.closePath(); ctx.fill();
  ctx.fillStyle = "#fff"; ctx.fillRect(3, -31, 14, 4); ctx.beginPath(); ctx.arc(2, -44, 3, 0, 6.28); ctx.fill();
  ctx.restore();
}

/** Draws the whole team with the sleigh at (x, y). `s` is the scale and `t` the time in ms. */
export function drawSanta(ctx: Ctx, x: number, y: number, s: number, t: number): void {
  const ph = t / 90;
  for (let i = 0; i < 12; i++) {
    const a = 1 - i / 12;
    const px = x - 30 * s - i * 14 * s;
    const py = y + 14 * s + Math.sin(t / 100 + i) * 8 * s;
    ctx.fillStyle = `rgba(255,230,150,${a.toFixed(2)})`;
    ctx.beginPath(); ctx.arc(px, py, Math.max(0.5, 3 * s * (1 - i / 14)), 0, 6.28); ctx.fill();
  }
  ctx.strokeStyle = "#6b4a2a";
  ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.moveTo(x + 40 * s, y); ctx.lineTo(x + 100 * s, y - 6 * s); ctx.lineTo(x + 160 * s, y - 6 * s); ctx.stroke();
  sleigh(ctx, x, y, s);
  deer(ctx, x + 100 * s, y - 2 * s + Math.sin(ph) * 2, s, ph, false);
  deer(ctx, x + 160 * s, y - 2 * s + Math.sin(ph + 1) * 2, s, ph + 1, true);
}

/** Santa flies on the 24th and 25th of December, on his own. Any other day he comes when asked. */
export function isSantaDay(d: Date): boolean {
  return d.getMonth() === 11 && (d.getDate() === 24 || d.getDate() === 25);
}
