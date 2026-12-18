export interface WindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WindowSize {
  width: number;
  height: number;
}

/** Keep a desktop window fully reachable after a display is removed or its scaling changes. */
export function fitWindowBounds(bounds: WindowBounds, workArea: WindowBounds, minimum: WindowSize): WindowBounds {
  const width = Math.min(workArea.width, Math.max(Math.min(minimum.width, workArea.width), bounds.width));
  const height = Math.min(workArea.height, Math.max(Math.min(minimum.height, workArea.height), bounds.height));
  const maxX = workArea.x + workArea.width - width;
  const maxY = workArea.y + workArea.height - height;
  return {
    x: Math.min(Math.max(bounds.x, workArea.x), maxX),
    y: Math.min(Math.max(bounds.y, workArea.y), maxY),
    width,
    height,
  };
}

export function sameWindowBounds(left: WindowBounds, right: WindowBounds): boolean {
  return left.x === right.x && left.y === right.y && left.width === right.width && left.height === right.height;
}
