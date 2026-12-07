import type { RecordEntry } from "../../context/types.ts";
import type { TimelineEntryInput, TimelineEntryType } from "../../types/timeline-types.ts";
import { logger } from "../../utils/logger.ts";
import type { TagTeamHooks, TagTeamRecordEvent, TagTeamTimelineEvent } from "./types.ts";

export type TagTeamLedgerContext = {
  addRecord: (entry: RecordEntry) => void;
  nextRecordID: () => string;
  timeline?: (entry: TimelineEntryInput) => unknown;
};

const TIMELINE_TYPES: ReadonlySet<string> = new Set([
  "task_started",
  "task_completed",
  "task_failed",
  "checkpoint",
]);

function timelineType(type: TagTeamTimelineEvent["type"]): TimelineEntryType {
  return TIMELINE_TYPES.has(type) ? type : "checkpoint";
}

export function createTagTeamHooks(ledger: TagTeamLedgerContext): TagTeamHooks {
  return {
    record: (event: TagTeamRecordEvent) => {
      try {
        ledger.addRecord({
          id: ledger.nextRecordID(),
          timestamp: new Date().toISOString(),
          agent: event.agent,
          type: event.type,
          title: event.title,
          detail: event.detail,
          ...(event.severity ? { severity: event.severity } : {}),
          provenance: "tool_observed",
        });
      } catch (e) {
        logger.debug("[tawassul] tag-team record write failed:", e);
      }
    },
    timeline: (event: TagTeamTimelineEvent) => {
      if (!ledger.timeline) return;
      try {
        ledger.timeline({
          type: timelineType(event.type),
          summary: event.summary,
          ...(event.agent !== undefined ? { agent: event.agent } : {}),
          ...(event.durationMs !== undefined ? { durationMs: event.durationMs } : {}),
          ...(event.success !== undefined ? { success: event.success } : {}),
          ...(event.metadata ? { metadata: event.metadata } : {}),
        });
      } catch (e) {
        logger.debug("[tawassul] tag-team timeline write failed:", e);
      }
    },
  };
}
