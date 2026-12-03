import "./proof-log-isolate.ts";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deriveVariantSpec, parseAddInput, qualifyTombstonedDerived, validateAddInput } from "../src/tools/agent-add-helpers.ts";
import { buildAgents } from "../src/scripts/gen-opencode-config.ts";

let passed = 0;

function fail(msg: string): never {
  console.error(`PROOF FAIL: ${msg}`);
  process.exitCode = 1;
  throw new Error(msg);
}

function assert(cond: unknown, name: string): void {
  if (!cond) fail(name);
  passed += 1;
  console.log(`ok ${name}`);
}

const known = deriveVariantSpec("analyst", "opencode/big-pickle");
assert(known !== null && known.tag === "analyst-pickle" && known.from === "analyst", "a catalog model derives the short suffix");
const custom = deriveVariantSpec("dev", "opencode/exo-free");
assert(custom !== null && custom.tag === "dev-exo-free" && custom.from === "dev", "a provider custom derives the full slug");
assert(deriveVariantSpec("tawa", "opencode/big-pickle") === null, "tawa never derives a variant");
assert(deriveVariantSpec("custom", "opencode/big-pickle") === null, "a non-specialization never derives");
assert(deriveVariantSpec("analyst", "") === null, "an empty model never derives");

const parsed = parseAddInput("analyst with model Exo Free from opencode");
assert(parsed !== null && parsed.specs.join(",") === "analyst-exo-free", "the parser rewrites a bare base before validation");
assert(parsed !== null && parsed.derived["analyst-exo-free"] === "analyst", "the parser records the derivation source");
const explicit = parseAddInput("analyst-mimo with model Exo Free from opencode");
assert(explicit !== null && Object.keys(explicit.derived).length === 0, "an explicit suffix records no derivation");

const tombstoned = new Set(["analyst-inkling-2-small"]);
const qualified = qualifyTombstonedDerived(
  ["analyst-inkling-2-small"],
  { "analyst-inkling-2-small": "analyst" },
  "nvidia/thinkingmachines/inkling-2-small",
  tombstoned,
);
assert(
  qualified.specs.join(",") === "analyst-nvidia-inkling-2-small",
  "a tombstoned derived tag gains the provider prefix",
);
assert(
  qualified.derived["analyst-nvidia-inkling-2-small"] === "analyst",
  "the provider-qualified tag keeps its derivation source",
);
const freeDerived = qualifyTombstonedDerived(
  ["analyst-inkling-2-small"],
  { "analyst-inkling-2-small": "analyst" },
  "nvidia/thinkingmachines/inkling-2-small",
  new Set(),
);
assert(freeDerived.specs.join(",") === "analyst-inkling-2-small", "a non-tombstoned derived tag is unchanged");
assert(
  validateAddInput(["analyst-inkling-2-small"], "nvidia/thinkingmachines/inkling-2-small") !== null,
  "an unlisted custom suffix is rejected without history",
);
assert(
  validateAddInput(["analyst-inkling-2-small"], "nvidia/thinkingmachines/inkling-2-small", {}, tombstoned) === null,
  "a deleted variant can be restored by name",
);
const duplicate = qualifyTombstonedDerived(
  ["analyst-inkling-2-small", "analyst-inkling-2-small"],
  { "analyst-inkling-2-small": "analyst" },
  "nvidia/thinkingmachines/inkling-2-small",
  tombstoned,
);
assert(
  duplicate.specs.join(",") === "analyst-nvidia-inkling-2-small,analyst-nvidia-inkling-2-small",
  "a repeated spec reuses one qualified tag",
);

const fixtureDir = mkdtempSync(join(tmpdir(), "tawassul-s036-"));
const fixture = join(fixtureDir, "models.json");
writeFileSync(fixture, JSON.stringify({ google: { models: { "gemini-flash-lite-latest": {} } } }));
const previousModels = process.env.TAWASSUL_MODELS_JSON;
process.env.TAWASSUL_MODELS_JSON = fixture;
try {
  const servedModel = "google/gemini-flash-lite-latest";
  const servedDerived = deriveVariantSpec("analyst", servedModel, "google");
  assert(
    servedDerived !== null && servedDerived.tag === "analyst-gemini",
    "a served catalog model derives its short suffix",
  );
  const servedQualified = qualifyTombstonedDerived(
    [servedDerived!.tag],
    { [servedDerived!.tag]: "analyst" },
    servedModel,
    new Set([servedDerived!.tag]),
  );
  assert(
    servedQualified.specs.join(",") === "analyst-google-gemini",
    "a served tombstoned tag gains the provider prefix",
  );
  assert(
    validateAddInput(servedQualified.specs, servedModel, servedQualified.derived, new Set([servedDerived!.tag])) === null,
    "a provider-qualified derived tag survives validation while the provider serves the model",
  );
  assert(
    validateAddInput(["analyst-google-gemini"], servedModel) === null,
    "an explicitly re-added provider-qualified tag is governed by the provider's model",
  );
} finally {
  if (previousModels === undefined) delete process.env.TAWASSUL_MODELS_JSON;
  else process.env.TAWASSUL_MODELS_JSON = previousModels;
  rmSync(fixtureDir, { recursive: true, force: true });
}

const management = readFileSync("src/tools/agent-management.ts", "utf8");
assert(management.includes('t("addagentBareBaseRefused"'), "the add write path refuses a bare base");
assert(management.includes("parsed.derived"), "the add output reports each derived variant");
assert(
  management.includes("qualifyTombstonedDerived(parsed.specs, parsed.derived, parsed.model, deletedNames)"),
  "the add handler qualifies a tombstoned derived tag before validation",
);
assert(
  management.includes("unpersistDeletedAgents(ctx, variantUndo)"),
  "the add handler clears the deletion entry for a restored variant",
);
assert(
  management.includes('channel.askForRoot(title, { type: "confirm", default: false }, cctx.sessionID)'),
  "kick bulk routes approval to the root session",
);
assert(management.includes("channel.hasPending(answerSession)"), "kick bulk refuses to stack on a pending card");
assert(management.includes("kickBulkConfirmRequired"), "kick bulk fails closed when the channel is unavailable");

const messages = JSON.parse(readFileSync("src/i18n/en.json", "utf8")) as Record<string, string>;
assert(typeof messages["addagentBareBaseRefused"] === "string", "the refusal message exists");
assert(typeof messages["addagentDerived"] === "string", "the derivation announcement exists");

const scorecard = readFileSync("scripts/boot-scorecard-v2.sh", "utf8");
assert(scorecard.includes("XDG_DATA_HOME relative"), "a relative XDG data dir is refused");
assert(scorecard.includes("command -v python3"), "python3 is a hard shell requirement");
const cryptoSource = readFileSync("src/utils/crypto.ts", "utf8");
assert(cryptoSource.includes("randomBytes"), "HMAC keys are generated in-process");
assert(!cryptoSource.includes("openssl"), "HMAC key generation never shells out to openssl");

const policySource = readFileSync("src/security-policy.ts", "utf8");
assert(!policySource.includes("DELETED_" + "AGENTS"), "the static deletion list is gone from the security policy");
assert(buildAgents()["analyst-minimax"] !== undefined, "default generation keeps every catalog variant");
assert(buildAgents()["analyst-ling"] === undefined, "a retired model emits no variant");

console.log(`PROOF PASS: the agent-management hardening week is ported (${passed} assertions)`);
