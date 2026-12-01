export interface FileChunk {
  id: string;
  repo: string;
  path: string;
  startLine: number;
  endLine: number;
  symbol: string | null;
  content: string;
}

const MAX_CHUNK_CHARS = 1_800;
const OVERLAP_LINES = 4;

const SYMBOL_PATTERNS = [
  /^\s*(?:public|private|internal|protected|static|sealed|partial|abstract|async|\s)*\b(?:class|struct|interface|record|enum)\s+([A-Za-z_][A-Za-z0-9_]*)/,
  /^\s*(?:public|private|internal|protected|static|virtual|override|async|extern|\s)+[\w<>?\[\],.\s]+\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/,
  /^\s*(?:export\s+)?(?:async\s+)?(?:function|class|interface|type)\s+([A-Za-z_][A-Za-z0-9_]*)/,
  /^\s*(?:pub\s+)?(?:async\s+)?(?:fn|struct|enum|trait|impl)\s+([A-Za-z_][A-Za-z0-9_]*)/,
  /^\s*function\s+([A-Za-z_][A-Za-z0-9_-]*)/i,
  /^(#{1,3})\s+(.+)$/,
];

function detectSymbol(line: string): string | null {
  for (const pattern of SYMBOL_PATTERNS) {
    const match = line.match(pattern);
    if (match) {
      return (match[2] ?? match[1] ?? "").trim().slice(0, 80) || null;
    }
  }
  return null;
}

/**
 * Deterministic short hash (FNV-1a 64-bit hex) so Vectorize IDs always stay <= 64 bytes.
 */
export function chunkVectorId(repo: string, path: string, index: number): string {
  const input = `${repo}:${path}`;
  let h1 = 0x811c9dc5;
  let h2 = 0xcbf29ce4;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + i;
    h2 = Math.imul(h2, 0x01000193);
  }
  const hex = `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
  return `chk_${hex}_${index}`;
}

/**
 * Splits a text file into boundary-aware chunks (headings, classes, functions)
 * sized cleanly for `@cf/baai/bge-base-en-v1.5` (512 token window).
 */
export function chunkFileContent(repo: string, path: string, content: string): FileChunk[] {
  const normalized = content.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  if (lines.length === 0 || !normalized.trim()) return [];

  const chunks: FileChunk[] = [];
  let startIdx = 0;
  let activeSymbol: string | null = null;
  let chunkIndex = 0;

  while (startIdx < lines.length) {
    let charCount = 0;
    let endIdx = startIdx;
    let chunkSymbol = activeSymbol;

    while (endIdx < lines.length) {
      const line = lines[endIdx];
      const sym = detectSymbol(line);
      if (sym && endIdx > startIdx && charCount >= MAX_CHUNK_CHARS * 0.45) {
        // Start a fresh chunk on major class/function/heading boundaries once chunk is substantial
        break;
      }
      if (sym) {
        activeSymbol = sym;
        if (!chunkSymbol) chunkSymbol = sym;
      }

      if (charCount + line.length + 1 > MAX_CHUNK_CHARS && endIdx > startIdx) {
        break;
      }
      charCount += line.length + 1;
      endIdx++;
    }

    const slice = lines.slice(startIdx, endIdx).join("\n").trim();
    if (slice) {
      chunks.push({
        id: chunkVectorId(repo, path, chunkIndex++),
        repo,
        path,
        startLine: startIdx + 1,
        endLine: endIdx,
        symbol: chunkSymbol,
        content: slice,
      });
    }

    if (endIdx >= lines.length) break;
    startIdx = Math.max(startIdx + 1, endIdx - OVERLAP_LINES);
  }

  return chunks;
}

const INDEXABLE_EXTENSIONS = new Set([
  ".cs",
  ".xaml",
  ".csproj",
  ".slnx",
  ".appxmanifest",
  ".sccd",
  ".manifest",
  ".xml",
  ".ps1",
  ".psm1",
  ".md",
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".rs",
  ".toml",
  ".json",
  ".jsonc",
  ".yml",
  ".yaml",
  ".sql",
]);

export function isIndexableFile(path: string, sizeBytes?: number): boolean {
  if (sizeBytes !== undefined && sizeBytes > 250_000) return false;
  const lower = path.toLowerCase();
  if (
    lower.includes("/bin/") ||
    lower.includes("/obj/") ||
    lower.includes("node_modules/") ||
    lower.startsWith("dist/") ||
    lower.includes("/dist/") ||
    lower.endsWith("package-lock.json") ||
    lower.endsWith(".min.js") ||
    lower.endsWith(".min.css")
  ) {
    return false;
  }
  const dot = lower.lastIndexOf(".");
  if (dot === -1) return false;
  return INDEXABLE_EXTENSIONS.has(lower.slice(dot));
}
