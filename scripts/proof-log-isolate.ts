import { join } from "node:path";
import { tmpdir } from "node:os";

if (process.env.TAWASSUL_LOG_FILE_KEEP !== "1") {
  process.env.TAWASSUL_LOG_FILE = join(tmpdir(), `tawassul-proof-${process.pid}.log`);
}
process.env.TAWASSUL_TAG_TEAM_ACTIVE_FILE = join(
  tmpdir(),
  `tawassul-proof-${process.pid}-tag-team-active.json`,
);
