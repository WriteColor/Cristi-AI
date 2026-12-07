const ANSI_REGEX = /\x1b\[[0-9;]*[a-zA-Z]/g;

export function stripAnsi(str: string): string {
  return str.replace(ANSI_REGEX, '');
}

export function visibleWidth(str: string): number {
  return stripAnsi(str).length;
}

export function padRight(str: string, targetWidth: number): string {
  const current = visibleWidth(str);
  if (current >= targetWidth) return str;
  return str + ' '.repeat(targetWidth - current);
}

export function padLeft(str: string, targetWidth: number): string {
  const current = visibleWidth(str);
  if (current >= targetWidth) return str;
  return ' '.repeat(targetWidth - current) + str;
}

export function padCenter(str: string, targetWidth: number): string {
  const current = visibleWidth(str);
  if (current >= targetWidth) return str;
  const left = Math.floor((targetWidth - current) / 2);
  const right = targetWidth - current - left;
  return ' '.repeat(left) + str + ' '.repeat(right);
}

export function truncateVisible(str: string, maxWidth: number, ellipsis: string = '…'): string {
  if (maxWidth <= 0) return '';
  if (visibleWidth(str) <= maxWidth) return str;

  const ellipsisLen = visibleWidth(ellipsis);
  const targetMax = Math.max(1, maxWidth - ellipsisLen);

  let visibleCount = 0;
  let result = '';
  let inEscape = false;

  for (let i = 0; i < str.length; i++) {
    const char = str[i];
    if (char === '\x1b') {
      inEscape = true;
      result += char;
      continue;
    }
    if (inEscape) {
      result += char;
      if (/[a-zA-Z]/.test(char)) {
        inEscape = false;
      }
      continue;
    }

    if (visibleCount < targetMax) {
      result += char;
      visibleCount++;
    } else {
      break;
    }
  }

  return result + '\x1b[0m' + ellipsis;
}

export function wordWrap(text: string, maxWidth: number): string[] {
  if (maxWidth <= 0) return [''];
  const words = text.split(' ');
  const lines: string[] = [];
  let currentLine = '';

  for (const word of words) {
    if (!currentLine) {
      if (visibleWidth(word) > maxWidth) {
        // Palabra extremadamente larga, recortar
        lines.push(truncateVisible(word, maxWidth));
      } else {
        currentLine = word;
      }
    } else {
      if (visibleWidth(currentLine) + 1 + visibleWidth(word) <= maxWidth) {
        currentLine += ' ' + word;
      } else {
        lines.push(currentLine);
        currentLine = word;
      }
    }
  }

  if (currentLine) {
    lines.push(currentLine);
  }

  return lines.length > 0 ? lines : [''];
}

export function formatTime(date: Date = new Date()): string {
  const h = String(date.getHours()).padStart(2, '0');
  const m = String(date.getMinutes()).padStart(2, '0');
  const s = String(date.getSeconds()).padStart(2, '0');
  return `${h}:${m}:${s}`;
}

export function formatUptime(secondsTotal: number): string {
  const h = String(Math.floor(secondsTotal / 3600)).padStart(2, '0');
  const m = String(Math.floor((secondsTotal % 3600) / 60)).padStart(2, '0');
  const s = String(Math.floor(secondsTotal % 60)).padStart(2, '0');
  return `${h}:${m}:${s}`;
}
