/** Scales a vector to unit length (cosine search); a zero vector is returned unchanged. */
export function normalize(vector: number[]): number[] {
  const norm = Math.hypot(...vector);
  return norm === 0 ? vector : vector.map((v) => v / norm);
}
