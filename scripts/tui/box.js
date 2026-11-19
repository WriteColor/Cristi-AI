import { getVisibleWidth, padRight, padCenter, truncate, wrapLine } from './stringWidth.js';

export const BORDERS = {
  topLeft: '┌',
  topRight: '┐',
  bottomLeft: '└',
  bottomRight: '┘',
  horizontal: '─',
  vertical: '│',
  dividerLeft: '├',
  dividerRight: '┤',
  dividerHorizontal: '─'
};

export const COLORS = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  cyan: '\x1b[36m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  red: '\x1b[31m',
  magenta: '\x1b[35m',
  gray: '\x1b[90m',
  white: '\x1b[37m'
};

export function getTerminalWidth() {
  const termCols = (process.stdout.isTTY && process.stdout.columns) ? process.stdout.columns : 88;
  return Math.max(84, Math.min(termCols - 2, 108));
}

export function drawBox({ title = '', width, lines = [], borderColor = COLORS.cyan }) {
  const targetWidth = width || getTerminalWidth();
  const innerWidth = targetWidth - 2;
  const output = [];

  // 1. Línea superior con título centrado si existe
  if (title) {
    const rawTitle = title.trim();
    const maxTitleWidth = innerWidth - 4;
    const cleanTitle = getVisibleWidth(rawTitle) > maxTitleWidth
      ? ` ${truncate(rawTitle, maxTitleWidth)} `
      : ` ${rawTitle} `;
    const titleWidth = getVisibleWidth(cleanTitle);
    const available = innerWidth - titleWidth;
    const leftCount = Math.max(1, Math.floor(available / 2));
    const rightCount = Math.max(1, available - leftCount);
    output.push(
      `${borderColor}${BORDERS.topLeft}${BORDERS.horizontal.repeat(leftCount)}${COLORS.bold}${COLORS.white}${cleanTitle}${COLORS.reset}${borderColor}${BORDERS.horizontal.repeat(rightCount)}${BORDERS.topRight}${COLORS.reset}`
    );
  } else {
    output.push(`${borderColor}${BORDERS.topLeft}${BORDERS.horizontal.repeat(innerWidth)}${BORDERS.topRight}${COLORS.reset}`);
  }

  // 2. Líneas de contenido (wrap completo sin recortar jamás con puntos suspensivos)
  for (const rawLine of lines) {
    if (rawLine === '---') {
      output.push(`${borderColor}${BORDERS.dividerLeft}${BORDERS.dividerHorizontal.repeat(innerWidth)}${BORDERS.dividerRight}${COLORS.reset}`);
    } else {
      const splitLines = String(rawLine).split('\n');
      for (const line of splitLines) {
        const wrappedLines = wrapLine(line, innerWidth);
        for (const subLine of wrappedLines) {
          const paddedLine = padRight(subLine, innerWidth);
          output.push(`${borderColor}${BORDERS.vertical}${COLORS.reset}${paddedLine}${borderColor}${BORDERS.vertical}${COLORS.reset}`);
        }
      }
    }
  }

  // 3. Línea inferior
  output.push(`${borderColor}${BORDERS.bottomLeft}${BORDERS.horizontal.repeat(innerWidth)}${BORDERS.bottomRight}${COLORS.reset}`);
  return output.join('\n');
}

export function drawRow(label, value, width) {
  const targetWidth = width || getTerminalWidth();
  const inner = targetWidth - 4; // Borde y padding
  const labelWidth = getVisibleWidth(label);
  const valueWidth = getVisibleWidth(value);
  const availableSpace = inner - labelWidth - valueWidth;
  if (availableSpace >= 1) {
    return ` ${label}${' '.repeat(availableSpace)}${value} `;
  }
  // Si no cabe en una sola línea, desglosar en fila indentada sin cortar
  return ` ${label}\n   ${COLORS.gray}↳ ${value}${COLORS.reset}`;
}

export default {
  BORDERS,
  COLORS,
  getTerminalWidth,
  drawBox,
  drawRow
};
