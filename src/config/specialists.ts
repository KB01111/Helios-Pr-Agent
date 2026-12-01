export interface SpecialistLens {
  id: string;
  name: string;
  checklist: string;
}

const SPECIALIST_CATALOG: Record<string, SpecialistLens> = {
  correctness: {
    id: "correctness",
    name: "Functional Correctness",
    checklist:
      "Verify state transitions, boundary conditions, nullability/error handling, contract alignment with PR title/linked issue, and regressions in callers or tests. Ignore pure style nits.",
  },
  windows_api: {
    id: "windows_api",
    name: "Windows API / Win32 / P/Invoke",
    checklist:
      "Inspect P/Invoke signatures, x64 struct FieldOffset/packing, BOOLEAN (U1) vs BOOL (I4), Marshal.GetLastWin32Error() (especially AdjustTokenPrivileges), delegate GC rooting across native callbacks, handle/hook/AttachThreadInput leaks in finally blocks, DllNotFoundException/EntryPointNotFoundException fallbacks, and WH_KEYBOARD_LL thread/injection rules. Use search_microsoft_learn to confirm uncertain Windows API contracts.",
  },
  xbox_manifest: {
    id: "xbox_manifest",
    name: "Xbox Mode / MSIX Manifests",
    checklist:
      "Verify PackageFamilyName stability (KB01111.HeliosLauncher_5kwfp535vx8rc), windows.gamingApp + Microsoft.appCategory.gamingHome_8wekyb3d8bbwe + CustomCapability.SCCD, startupTask default Enabled=false, protocol handlers (windows.gaming / helios-launcher), Game Bar proxyStub integrity, and version sync.",
  },
  graphics_gpu: {
    id: "graphics_gpu",
    name: "Graphics / DirectComposition / Win2D",
    checklist:
      "Check GPU surface/brush disposal, GraphicsEngine.Suspended teardown during gameplay, CanvasDevice.DeviceLost recovery, generation guards on async image loads, DispatcherQueue marshaling for UISettings events, reduced-motion accessibility fallback, and XAML RenderTransform vs Composition Scale conflicts.",
  },
  concurrency_storage: {
    id: "concurrency_storage",
    name: "Concurrency / Async / SQLite",
    checklist:
      "Check UI-thread affinity (DispatcherQueue marshaling), async cancellation when backgrounded, lock/semaphore ordering (_libraryWrites), pin-vs-scan races, SQLite Pooling=false & WAL quarantine recovery, parameterized queries, and resource disposal on error paths.",
  },
  game_bar_uwp: {
    id: "game_bar_uwp",
    name: "Game Bar Widget (UWP / .NET Native)",
    checklist:
      "Enforce ultra-thin widget rule (zero timers, scans, SQLite, or hooks), verify LauncherFamily match, check UWP/.NET Native AOT compatibility (no .NET 10 APIs, check Default.rd.xml), off-thread XboxGameBarWidget event marshaling, Unloaded cleanup, and re-entrancy guards.",
  },
  installer_ps: {
    id: "installer_ps",
    name: "PowerShell Installer & Rollback",
    checklist:
      "Verify try/finally restoration of HKLM AllowDevelopmentWithoutDevLicense, elevation checks (Install only, not -HomeOnly/-RestoreXboxApp), StartupToGamingHome preservation invariants, parameter-set validation, and Pester test coverage in tests/Install-Helios.Tests.ps1.",
  },
  security: {
    id: "security",
    name: "Security & Untrusted Input",
    checklist:
      "Check command/process launch target validation (block UNC paths, arbitrary schemes, unvalidated args), SQL parameterization, secret/certificate/binary commits (.pfx/.cer/.snk/keys), GitHub Actions pull_request_target injection or unpinned third-party actions, and privilege escalation.",
  },
  rust_ffi: {
    id: "rust_ffi",
    name: "Rust / Unsafe / FFI",
    checklist:
      "Audit unsafe blocks, FFI ABI/layout alignment, pointer lifetimes, panic safety across FFI boundaries, thread safety (Send/Sync), and Cargo/Clippy hygiene.",
  },
  tests_ci: {
    id: "tests_ci",
    name: "Tests & Build/CI",
    checklist:
      "Verify x64 target alignment, DISABLE_XAML_GENERATED_MAIN and CustomCapability.SCCD packaging items, UWP MSBuild separation from Helios.slnx, and whether behavior changes include regression tests.",
  },
};

export interface SpecialistRoutingResult {
  prType: "feature" | "bugfix" | "refactor" | "infra" | "mixed";
  specialists: SpecialistLens[];
}

/**
 * Selects only the specialist review lenses relevant to the files touched in a PR
 * (e.g., a pure theme change won't activate Win32/DirectX specialists).
 * Works across both Helios Xbox and future repositories.
 */
export function selectSpecialistsForFiles(
  changedFiles: string[],
  prTitle = "",
): SpecialistRoutingResult {
  const active = new Set<string>(["correctness"]);
  let codeFiles = 0;
  let infraFiles = 0;

  for (const rawPath of changedFiles) {
    const p = rawPath.replace(/\\/g, "/").toLowerCase();

    if (
      p.includes("/windows/") ||
      p.endsWith("alttabhook.cs") ||
      p.endsWith("shellhooks.cs") ||
      p.endsWith("dwmthumbnail.cs") ||
      p.endsWith("controller.cs") ||
      p.endsWith("power.cs") ||
      p.endsWith("processmode.cs") ||
      p.endsWith("foreground.cs") ||
      p.endsWith("nativewindow.cs") ||
      p.endsWith("xboxmode.cs")
    ) {
      active.add("windows_api");
      active.add("concurrency_storage");
      active.add("security");
      codeFiles++;
    }

    if (
      p.endsWith("package.appxmanifest") ||
      p.endsWith(".sccd") ||
      p.endsWith("app.manifest") ||
      p.includes("xboxmode") ||
      p.includes("gaminghomestate")
    ) {
      active.add("xbox_manifest");
      infraFiles++;
    }

    if (
      p.includes("/graphics/") ||
      p.endsWith(".xaml") ||
      p.includes("dashboard.graphics") ||
      p.includes("dashboard.switcher") ||
      p.includes("dashboard.intro") ||
      p.includes("switcherwindow") ||
      p.includes("overlaywindow")
    ) {
      active.add("graphics_gpu");
      active.add("concurrency_storage");
      codeFiles++;
    }

    if (
      p.includes("librarystore") ||
      p.includes("dashboard.library") ||
      p.includes("dashboard.settings") ||
      p.includes("dashboard.overlay") ||
      p.includes("app.xaml.cs") ||
      p.includes("mainwindow.xaml.cs") ||
      p.includes("gamelaunch") ||
      p.endsWith(".sql")
    ) {
      active.add("concurrency_storage");
      active.add("security");
      codeFiles++;
    }

    if (p.includes("helios.gamebarwidget/")) {
      active.add("game_bar_uwp");
      active.add("xbox_manifest");
      codeFiles++;
    }

    if (p.endsWith(".ps1") || p.endsWith(".psm1") || p.startsWith("scripts/")) {
      active.add("installer_ps");
      active.add("security");
      infraFiles++;
    }

    if (p.endsWith(".rs") || p.endsWith("cargo.toml")) {
      active.add("rust_ffi");
      active.add("security");
      codeFiles++;
    }

    if (
      p.startsWith(".github/") ||
      p.endsWith(".csproj") ||
      p.endsWith(".slnx") ||
      p.endsWith("package.json") ||
      p.endsWith("wrangler.jsonc") ||
      p.includes("tests/") ||
      p.includes("auth") ||
      p.includes("security") ||
      p.endsWith(".pfx") ||
      p.endsWith(".cer") ||
      p.endsWith(".snk")
    ) {
      active.add("tests_ci");
      active.add("security");
      infraFiles++;
    }
  }

  const titleLower = prTitle.toLowerCase();
  let prType: SpecialistRoutingResult["prType"] = "mixed";
  if (/^(fix|bug|hotfix|harden|repair)\b/i.test(titleLower)) {
    prType = "bugfix";
  } else if (/^(feat|add|implement)\b/i.test(titleLower)) {
    prType = "feature";
  } else if (/^(refactor|clean|simplify)\b/i.test(titleLower)) {
    prType = "refactor";
  } else if (infraFiles > 0 && codeFiles === 0) {
    prType = "infra";
  }

  return {
    prType,
    specialists: [...active].map((id) => SPECIALIST_CATALOG[id]).filter(Boolean),
  };
}

export function formatSpecialistInstructions(routing: SpecialistRoutingResult): string {
  const lines = [
    `## Activated Specialist Review Lenses (PR type: ${routing.prType})`,
    "Focus deeply on the lenses below that correspond to the modified files:",
  ];
  for (const lens of routing.specialists) {
    lines.push(`- **${lens.name}**: ${lens.checklist}`);
  }
  return lines.join("\n");
}
