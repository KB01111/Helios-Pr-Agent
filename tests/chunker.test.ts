import { describe, expect, it } from "vitest";
import { chunkFileContent, chunkVectorId, isIndexableFile } from "../src/knowledge/chunker";

describe("Semantic code/doc chunker", () => {
  it("generates deterministic <=64-byte Vectorize IDs", () => {
    const id1 = chunkVectorId("KB01111/helios", "src/Helios.Launcher/Windows/AltTabHook.cs", 0);
    const id2 = chunkVectorId("KB01111/helios", "src/Helios.Launcher/Windows/AltTabHook.cs", 0);
    expect(id1).toBe(id2);
    expect(id1.length).toBeLessThanOrEqual(64);
  });

  it("chunks C# files with line ranges and detected symbols", () => {
    const sample = [
      "namespace Helios.Launcher.Windows;",
      "public sealed class AltTabHook",
      "{",
      "    public void Start() { }",
      "    public void Stop() { }",
      "}",
    ].join("\n");

    const chunks = chunkFileContent("KB01111/helios", "src/Helios.Launcher/Windows/AltTabHook.cs", sample);
    expect(chunks.length).toBe(1);
    expect(chunks[0].startLine).toBe(1);
    expect(chunks[0].endLine).toBe(6);
    expect(chunks[0].symbol).toBe("AltTabHook");
  });

  it("filters indexable source/doc files and skips binaries/build outputs", () => {
    expect(isIndexableFile("src/Helios.Launcher/Windows/AltTabHook.cs", 4000)).toBe(true);
    expect(isIndexableFile("src/Helios.Launcher/Package.appxmanifest", 3000)).toBe(true);
    expect(isIndexableFile("scripts/Install-Helios.ps1", 5000)).toBe(true);
    expect(isIndexableFile("src/Helios.Launcher/Assets/MenuSounds/Open.wav", 9000)).toBe(false);
    expect(isIndexableFile("src/Helios.Launcher/bin/Release/Helios.dll", 1000)).toBe(false);
  });
});
