/**
 * Build the installer binary by embedding the portable app as base64.
 *
 * Driven by scripts/build-prod.ts --type=installer (`bun run build:installer`),
 * which allocates the stamped build version and passes it in:
 *
 *   bun run scripts/build-installer.ts --target=bun-linux-x64-modern --version=0.0.44.1-alpha [--seed='...']
 *   bun run scripts/build-installer.ts --target=bun-windows-x64-modern --version=0.0.44.1-alpha [--seed='...']
 *
 * --version is required: the portable binary is looked up under the same stamped
 * version, so it must match the one the parent build produced. There is no
 * fallback to the base version — a mismatch would silently overwrite an
 * existing installer.
 *
 * The installer wizard entry is chosen by target: scripts/installer-wizard.ts
 * for POSIX (linux/darwin) targets, scripts/installer-wizard-windows.ts for
 * bun-windows-* targets. They are separate, platform-specific installers.
 *
 * Output: data/package/VSH_v{stamped-version}-{target-short}-installer
 */

import { readFile, writeFile, mkdir, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { resolvePackageDir } from "./lib/build-version";
import { exeSuffixForTarget, vec0LibForTarget } from "./lib/build-target";

const ROOT = join(import.meta.dir, "..");
const PROJECT = join(ROOT, "..");
const PACKAGE_DIR = resolvePackageDir(ROOT);
const GENERATED_DIR = join(ROOT, "scripts", "generated");
const DEV_DATA_DIR = join(PROJECT, "data", "dev");

const VERSION_FLAG = "--version=";

/**
 * Read the stamped build version handed down by scripts/build-prod.ts. Fails
 * loudly instead of falling back to the base version: the portable binary on
 * disk is named after the stamped version, so a fallback would either miss it
 * or collide with an existing installer.
 */
function requireStampedVersion(): string {
  const flag = process.argv.find((a) => a.startsWith(VERSION_FLAG));
  const value = flag ? flag.slice(VERSION_FLAG.length) : "";
  if (!value) {
    throw new Error(
      `Missing ${VERSION_FLAG}<version>. Build installers through ` +
        "`bun run build:installer` (scripts/build-prod.ts --type=installer) so the " +
        "portable binary and the installer carry the same stamped version.",
    );
  }
  return value;
}

const targetFlag = process.argv.find(a => a.startsWith("--target="));
const target = targetFlag ? targetFlag.split("=")[1] : "bun";
const seedFlag = process.argv.find(a => a.startsWith("--seed="));
const seedArg = seedFlag ? seedFlag.split("=")[1] : "{}";
const targetShort = target === "bun" ? "" : target.replace(/^bun-/, "") + "-";

const exeSuffix = exeSuffixForTarget(target);

async function generateSeededData(): Promise<string> {
  let seed: any = {};
  try { seed = JSON.parse(seedArg); } catch { seed = {}; }

  const devConfigPath = join(DEV_DATA_DIR, "config.json");
  let devConfig: any = {};
  try { devConfig = JSON.parse(await readFile(devConfigPath, "utf-8")); } catch {}

  const mcps: any[] = [];
  const providers: any[] = [];
  const agentConfigs: any[] = [];
  const mds: { filename: string; content: string }[] = [];

  if (seed.mcps && Array.isArray(seed.mcps) && devConfig.mcpServers) {
    for (const selected of seed.mcps) {
      const match = devConfig.mcpServers.find(
        (m: any) => m.name === selected || m.displayName === selected || JSON.stringify(m) === JSON.stringify(selected)
      );
      if (match) mcps.push(match);
    }
  }

  if (seed.providers && Array.isArray(seed.providers) && devConfig.providers) {
    for (const selected of seed.providers) {
      const match = devConfig.providers.find((p: any) => p.displayName === selected);
      if (match) providers.push(match);
    }
  }

  if (seed.agents && Array.isArray(seed.agents) && devConfig.agents) {
    for (const agentName of seed.agents) {
      const agentCfg = devConfig.agents[agentName];
      if (!agentCfg) {
        console.warn(`Warning: Agent "${agentName}" not found in config.agents`);
        continue;
      }
      const entry: any = { name: agentName };
      const cleanConfig = { ...agentCfg };
      if (cleanConfig.agentMd) {
        const path = cleanConfig.agentMd.path;
        if (path) {
          try {
            entry.agentMdContent = await readFile(path, "utf-8");
          } catch (e) {
            console.warn(`Warning: Could not read agent MD ${path}`);
          }
        }
        cleanConfig.agentMd = { mode: cleanConfig.agentMd.mode || "inline" };
      }
      if (cleanConfig.skillMds && Array.isArray(cleanConfig.skillMds)) {
        entry.skillMdContents = [];
        cleanConfig.skillMds = cleanConfig.skillMds.map((sm: any) => ({ name: sm.name, mode: sm.mode || "inline" }));
        for (const sm of agentCfg.skillMds) {
          if (sm.path) {
            try {
              entry.skillMdContents.push({ filename: sm.name || sm.path.split("/").pop(), content: await readFile(sm.path, "utf-8") });
            } catch (e) {
              console.warn(`Warning: Could not read skill MD ${sm.path}`);
            }
          }
        }
      }
      entry.config = cleanConfig;
      agentConfigs.push(entry);
    }
  }

  if (seed.mds && Array.isArray(seed.mds)) {
    for (const mdFile of seed.mds) {
      const mdPath = join(DEV_DATA_DIR, "mds", mdFile);
      try {
        const content = await readFile(mdPath, "utf-8");
        mds.push({ filename: mdFile, content });
      } catch (e) {
        console.warn(`Warning: Could not read MD ${mdPath}`);
      }
    }
  }

  const hasData = mcps.length > 0 || providers.length > 0 || agentConfigs.length > 0 || mds.length > 0;
  if (!hasData) return "";

  const serialized = `// Generated by build-installer.ts — do not edit by hand.
// Dev data seeded by the user at packaging time.

export const SEEDED_DATA = {
  mcps: ${JSON.stringify(mcps, null, 2)},
  providers: ${JSON.stringify(providers, null, 2)},
  agentConfigs: ${JSON.stringify(agentConfigs, null, 2)},
  mds: ${JSON.stringify(mds, null, 2)},
};
`;

  const seededPath = join(GENERATED_DIR, "seeded-data.ts");
  await writeFile(seededPath, serialized, "utf-8");
  console.log(`Wrote seeded data: ${seededPath}`);
  return seededPath;
}

async function main() {
  const buildVersion = requireStampedVersion();
  const portableName = `VSH_v${buildVersion}-${targetShort}`;
  const portablePath = join(PACKAGE_DIR, portableName + exeSuffix);

  if (!existsSync(portablePath)) {
    throw new Error(
      `Portable binary not found at ${portablePath}. ` +
        "Build it for the same stamped version first (bun run build:installer).",
    );
  }

  console.log(`Reading portable binary: ${portablePath}`);
  const portableBuf = await readFile(portablePath);
  const base64 = portableBuf.toString("base64");

  await mkdir(GENERATED_DIR, { recursive: true });

  const generatedTs = `// Generated by scripts/build-installer.ts — do not edit by hand.
// Contains the portable binary as a base64-encoded constant.

export const PORTABLE_BINARY_BASE64 = ${JSON.stringify(base64)};
export const PORTABLE_SIZE = ${portableBuf.length};
`;

  const generatedPath = join(GENERATED_DIR, "embedded-portable.ts");
  await writeFile(generatedPath, generatedTs, "utf-8");
  console.log(`Wrote embedded portable: ${generatedPath} (${(portableBuf.length / 1024 / 1024).toFixed(1)} MB)`);

  // Embed sqlite-vec native extension for install-time extraction.
  // Selected by build target so Windows installers embed vec0.dll, not the
  // Linux vec0.so that the host happens to have installed.
  const vecPkg = Bun.resolveSync("sqlite-vec/package.json", join(ROOT, "_backend", "src"));
  const vecRoot = join(dirname(vecPkg), "..");
  const vec0Lib = vec0LibForTarget(ROOT, vecRoot, target);
  let vec0Embed = "";
  let vec0Filename = "vec0.so";
  if (vec0Lib) {
    const vec0Buf = await readFile(vec0Lib.path);
    vec0Embed = vec0Buf.toString("base64");
    vec0Filename = vec0Lib.filename;
    console.log(
      `Embedded ${vec0Lib.filename} (${(vec0Buf.length / 1024).toFixed(0)} KB) for ${target}`
    );
  } else if (!target.startsWith("bun-") || target.startsWith("bun-linux")) {
    throw new Error(
      `vec0 native lib not found for target "${target}" — vector search will be broken in the installer. ` +
        "Run \"bun install\" so the matching sqlite-vec platform package is available."
    );
  } else {
    console.warn(
      `WARNING: sqlite-vec native lib not found for target "${target}". ` +
        "Vector search will be DISABLED in this installer. " +
        "Install the matching platform package (e.g. \"bun add sqlite-vec-windows-x64\") to enable it."
    );
  }
  const vec0GenPath = join(GENERATED_DIR, "embedded-vec0.ts");
  await writeFile(
    vec0GenPath,
    `// Generated by scripts/build-installer.ts — do not edit by hand.

export const VEC0_SO_BASE64 = ${JSON.stringify(vec0Embed)};
export const VEC0_SO_FILENAME = ${JSON.stringify(vec0Filename)};
`,
    "utf-8"
  );

  const seedArgStr = seedArg;
  if (seedArgStr && seedArgStr !== "{}") {
    await generateSeededData();
  }

  const installerName = `VSH_v${buildVersion}-${targetShort}installer`;
  const installerPath = join(PACKAGE_DIR, installerName + exeSuffix);

  if (existsSync(installerPath)) {
    await rm(installerPath, { force: true });
  }

  // Use a platform-specific installer wizard: Windows targets get a dedicated
  // Windows-native installer; all POSIX targets share the existing Linux one.
  const wizardEntry = target.startsWith("bun-windows")
    ? "installer-wizard-windows.ts"
    : "installer-wizard.ts";

  console.log(`Compiling installer (${wizardEntry}): ${installerPath}`);
  const proc = Bun.spawn(
    [
      "bun",
      "build",
      join(ROOT, "scripts", wizardEntry),
      "--compile",
      "--outfile",
      installerPath,
      "--target",
      target,
      "--define",
      `process.env.APP_VERSION="${buildVersion}"`,
      "--define",
      `process.env.BUILD_TIMESTAMP="${new Date().toISOString()}"`,
    ],
    {
      cwd: ROOT,
      stdout: "inherit",
      stderr: "inherit",
    },
  );
  const code = await proc.exited;
  if (code !== 0) {
    throw new Error(`Installer build failed (${code})`);
  }

  // Clean up generated files and intermediate base binary
  await rm(generatedPath, { force: true });
  await rm(vec0GenPath, { force: true });
  const seededPath = join(GENERATED_DIR, "seeded-data.ts");
  if (existsSync(seededPath)) await rm(seededPath, { force: true });
  if (existsSync(portablePath) && portablePath !== installerPath) {
    await rm(portablePath, { force: true });
  }

  console.log("=== Installer build complete ===");
  console.log(`Installer: ${installerPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
