export type LatLng = [number, number];

export type MeasuredRoute = { points: LatLng[]; at: number[]; length: number };

/** Distances along a road, in degrees corrected for latitude: enough for an even speed on a small map. */
export function measureRoute(points: LatLng[]): MeasuredRoute {
  const at = [0];
  for (let i = 1; i < points.length; i += 1) {
    const scale = Math.cos((points[i][0] * Math.PI) / 180);
    at.push(at[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], (points[i][1] - points[i - 1][1]) * scale));
  }
  return { points, at, length: at[at.length - 1] };
}

/** Position and direction (degrees clockwise from north) after driving `distance`, there and back without a jump. */
export function pointAlong(route: MeasuredRoute, distance: number): { point: LatLng; heading: number } {
  const lap = ((distance % (2 * route.length)) + 2 * route.length) % (2 * route.length);
  const back = lap > route.length;
  const d = back ? 2 * route.length - lap : lap;
  let i = 1;
  while (i < route.at.length - 1 && route.at[i] < d) i += 1;
  const [a, b] = [route.points[i - 1], route.points[i]];
  const span = route.at[i] - route.at[i - 1] || 1;
  const t = Math.min(1, Math.max(0, (d - route.at[i - 1]) / span));
  const scale = Math.cos((a[0] * Math.PI) / 180);
  const heading = (Math.atan2((b[1] - a[1]) * scale, b[0] - a[0]) * 180) / Math.PI + (back ? 180 : 0);
  return { point: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], heading: (heading + 360) % 360 };
}
