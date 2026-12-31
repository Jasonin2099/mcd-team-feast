export const fen = y => Math.round(Number(y) * 100);
export const yuan = f => (Number.isFinite(Number(f)) ? Number(f) / 100 : 0).toFixed(2);
