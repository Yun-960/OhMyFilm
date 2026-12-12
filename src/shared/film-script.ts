export const isFilmScript = (path: string) => /\.(?:txt|md|markdown|fountain|screenplay)$/i.test(path);

const heading = /^(?:#{1,6}[ \t]+)?(?:第[零〇一二三四五六七八九十百两千\d]+[集话話回]|(?:episode|ep\.?)\s*\d+)(?=$|[\s.：:、–—-])/iu;

export function findEpisodeRanges(lines: string[]) {
  const starts = lines.flatMap((line, index) => heading.test(line.trim()) ? [{ title: line.trim().replace(/^#{1,6}[ \t]+/, ""), startLine: index + 1 }] : []);
  return starts.map((episode, index) => ({ ...episode, endLine: (starts[index + 1]?.startLine ?? (lines.length + 1)) - 1 }));
}
