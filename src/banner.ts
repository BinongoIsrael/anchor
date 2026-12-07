/**
 * Pixel-art Anchor grid (16x16) shared conceptually with assets/anchor-pixel.svg.
 *
 * Palette keys:
 *  '.' = transparent
 *  'O' = deep slate outline (#1E293B)
 *  'B' = ocean blue body    (#0284C7)
 *  'L' = sky blue highlight (#38BDF8)
 *  'G' = brass gold accent  (#F59E0B)
 *  'Y' = bright gold shine  (#FDE047)
 */
export const ANCHOR_PIXEL_GRID: readonly string[] = [
  '......OOOO......',
  '.....OGYYGO.....',
  '.....OG..GO.....',
  '......OOOO......',
  '..OOOOOOOOOOOO..',
  '.OGYOBLLLLBOYGO.',
  '..OOOOOLBOOOOO..',
  '......OLBO......',
  '......OLBO......',
  '..O...OLBO...O..',
  '.OLO..OLBO..OBO.',
  'OLBBO.OLBO.OBBBO',
  '.OBBBOOLBOOBBBO.',
  '..OBBBLLLLBBBO..',
  '....OOBBBBOO....',
  '......OOOO......',
];

const PALETTE: Record<string, readonly [number, number, number]> = {
  O: [30, 41, 59],
  B: [2, 132, 199],
  L: [56, 189, 248],
  G: [245, 158, 11],
  Y: [253, 224, 71],
};

const RESET = '\x1b[0m';

function fg([r, g, b]: readonly [number, number, number]): string {
  return `\x1b[38;2;${r};${g};${b}m`;
}

function bg([r, g, b]: readonly [number, number, number]): string {
  return `\x1b[48;2;${r};${g};${b}m`;
}

export interface RenderBannerOptions {
  color?: boolean;
  indent?: string;
}

/**
 * Determine whether ANSI color output should be used for the current terminal.
 */
export function supportsColor(): boolean {
  if (process.env.NO_COLOR !== undefined) {
    return false;
  }
  if (process.env.FORCE_COLOR && process.env.FORCE_COLOR !== '0') {
    return true;
  }
  return Boolean(process.stdout.isTTY);
}

/**
 * Render the 16x16 pixel-art anchor as an 8-line Unicode half-block graphic.
 */
export function renderPixelAnchor(options: RenderBannerOptions = {}): string {
  const useColor = options.color ?? supportsColor();
  const indent = options.indent ?? '  ';
  const lines: string[] = [];

  for (let y = 0; y < ANCHOR_PIXEL_GRID.length; y += 2) {
    const topRow = ANCHOR_PIXEL_GRID[y] ?? '';
    const bottomRow = ANCHOR_PIXEL_GRID[y + 1] ?? '';
    const width = Math.max(topRow.length, bottomRow.length);
    let line = indent;

    for (let x = 0; x < width; x++) {
      const top = topRow[x] ?? '.';
      const bottom = bottomRow[x] ?? '.';
      const topColor = PALETTE[top];
      const bottomColor = PALETTE[bottom];

      if (!topColor && !bottomColor) {
        line += ' ';
      } else if (topColor && !bottomColor) {
        line += useColor ? `${fg(topColor)}▀${RESET}` : '▀';
      } else if (!topColor && bottomColor) {
        line += useColor ? `${fg(bottomColor)}▄${RESET}` : '▄';
      } else if (topColor && bottomColor) {
        if (!useColor) {
          line += '█';
        } else if (top === bottom) {
          line += `${fg(topColor)}█${RESET}`;
        } else {
          line += `${fg(topColor)}${bg(bottomColor)}▀${RESET}`;
        }
      }
    }

    lines.push(line.replace(/\s+$/, ''));
  }

  return lines.join('\n');
}
