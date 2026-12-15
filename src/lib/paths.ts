export function joinPath(directoryPath: string, relativePath: string): string {
  const base = directoryPath.replace(/\/+$/, '')
  const tail = relativePath.replace(/^\/+/, '')
  return tail ? `${base}/${tail}` : base
}
