/** TypeScript and VS Code settings files may contain comments and trailing commas, so `JSON.parse` rejects valid ones. */
export function allowsJsonComments(filePath: string): boolean {
  return /(?:^|[\\/])(?:[tj]sconfig[^\\/]*|\.vscode[\\/][^\\/]+)\.json$/i.test(filePath);
}
