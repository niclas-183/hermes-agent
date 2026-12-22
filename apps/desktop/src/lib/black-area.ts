/**
 * Whether a large part of a picture is one pure black rectangle, as copy-protected video leaves behind in a
 * window's screenshot. The pixels cannot say why: an empty #000 page, app or terminal is just as black, so
 * the caller asks this only about browsers, and only as a question.
 */

/** The smallest share of the picture that counts. A rectangle this large is also at least this wide and this high. */
export const BLACKED_OUT_SHARE = 0.35

/** The largest rectangle under a row of column heights, in cells. */
function largestUnder(heights: readonly number[]): number {
  // Columns whose heights rise from left to right; a lower one closes every taller one before it.
  const open: { from: number; height: number }[] = []
  let largest = 0

  for (let column = 0; column <= heights.length; column++) {
    const height = heights[column] ?? 0
    let from = column

    while (open.length && open.at(-1)!.height >= height) {
      const closed = open.pop()!
      largest = Math.max(largest, closed.height * (column - closed.from))
      from = closed.from
    }

    open.push({ from, height })
  }

  return largest
}

/** The share (0 to 1) of an RGBA picture its largest rectangle of opaque #000 pixels covers. */
export function blackArea(rgba: ArrayLike<number>, width: number, height: number): number {
  // How many black pixels each column has in a row, up to the current one.
  const heights = new Array<number>(width).fill(0)
  let largest = 0

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 4
      // A transparent pixel reads as 0,0,0 too, but nothing is there.
      const black = rgba[at] === 0 && rgba[at + 1] === 0 && rgba[at + 2] === 0 && rgba[at + 3] === 255
      heights[x] = black ? heights[x]! + 1 : 0
    }

    largest = Math.max(largest, largestUnder(heights))
  }

  return width && height ? largest / (width * height) : 0
}

export const looksBlackedOut = (rgba: ArrayLike<number>, width: number, height: number) =>
  blackArea(rgba, width, height) >= BLACKED_OUT_SHARE
