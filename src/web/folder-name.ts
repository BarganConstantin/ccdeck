/** The last folder in a path, either separator, trailing ones ignored. Kept in
 *  a file of its own so the page's first load can name a folder without the
 *  Workspace's lazy code. */
export function folderName(p: string): string {
  const parts = p.split(/[\\/]+/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : p;
}
