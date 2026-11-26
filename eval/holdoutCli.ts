/**
 * 留出集门禁的打印格式。两份门禁（holdout2 / holdout3）共用，
 * 保证日志的列宽与顺序一致——否则人眼比对两份日志时会被排版带偏。
 */
import type { GateRow } from './holdout2Gate';

function fmt(v: number, unit: 'ratio' | 'percent'): string {
  return unit === 'ratio' ? String(v) : `${(v * 100).toFixed(2)}%`;
}

export function printGateRows(title: string, rows: readonly GateRow[]): void {
  console.log(`\n== ${title} ==`);
  for (const row of rows) {
    console.log(
      `  [${row.ok ? 'PASS' : 'FAIL'}] ${row.label.padEnd(20)} ` +
        `${fmt(row.before, row.unit).padStart(8)} → ${fmt(row.after, row.unit).padStart(8)}  ` +
        `${row.changeText.padEnd(10)} · ${row.basis}`,
    );
  }
}
