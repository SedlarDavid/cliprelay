import encodeQR from 'qr';

/** Draws `text` into the SVG path inside `figure`, with the four-module margin scanners expect. */
export function renderQr(figure: HTMLElement, text: string): void {
  const rows = encodeQR(text, 'raw', { ecc: 'medium', border: 4 });
  const squares = rows.flatMap((row, y) => row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : '')));
  figure.querySelector('svg')?.setAttribute('viewBox', `0 0 ${rows.length} ${rows.length}`);
  figure.querySelector('path')?.setAttribute('d', squares.join(''));
}
