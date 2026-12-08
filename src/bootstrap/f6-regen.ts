import { existsSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { releaseFSLock } from "../infra/file-lock.ts";
import { logger } from "../utils/logger.ts";
import {
  acquireOpencodeConfigLock,
  ensureBaseAgentFiles,
  sleepBootJitter,
} from "../utils/opencode-config.ts";
import { isInsideGlobalConfigDir } from "../utils/path-resolver.ts";

export async function regenerateProjectConfigPassively(): Promise<void> {
  try {
    const { checkGeneratedConfig, buildExpectedConfig, resolveGenPaths } =
      await import("../scripts/gen-opencode-config.ts");
    const paths = resolveGenPaths();
    if (isInsideGlobalConfigDir(paths.configPath)) {
      logger.debug(`[tawassul] F6 passive regen: refusing to write the global config ${paths.configPath}`);
      return;
    }
    if (!existsSync(paths.configPath)) return;
    await ensureBaseAgentFiles(paths.agentsDir);
    const chk = checkGeneratedConfig();
    if (chk.ok) return;
    const raw = readFileSync(paths.configPath, "utf-8");
    const expected = buildExpectedConfig(raw);
    if (expected !== raw) {
      const lockAnchor = dirname(paths.configPath);
      await sleepBootJitter();
      const { acquired, lockName, owner } = await acquireOpencodeConfigLock(lockAnchor);
      if (!acquired) {
        logger.debug(
          `[tawassul] F6 passive regen: config lock busy for ${paths.configPath} — skipping drift auto-fix this boot`,
        );
      } else {
        try {
          const rawLocked = readFileSync(paths.configPath, "utf-8");
          const expectedLocked = buildExpectedConfig(rawLocked);
          if (expectedLocked !== rawLocked) {
            const { atomicWriteFile } = await import("../utils/atomic.ts");
            await atomicWriteFile(paths.configPath, expectedLocked);
            logger.warn(
              `[tawassul] F6 passive regen: drift auto-fixed — ${chk.diff?.slice(0, 120) ?? "out of sync"}`,
            );
          }
        } finally {
          try {
            await releaseFSLock(lockName, owner);
          } catch (err) {
            logger.debug("[tawassul] F6 FS lock release failed:", err);
          }
        }
      }
    }
  } catch (e) {
    logger.debug(`[tawassul] F6 passive regen skipped: ${e instanceof Error ? e.message : String(e)}`);
  }
}
