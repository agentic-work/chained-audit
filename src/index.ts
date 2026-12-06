export { canonicalJson, toJsonValue, CanonicalizationError } from './canonical.js';
export type { JsonValue, JsonPrimitive } from './canonical.js';
export { recordHash, checkpointMac, digestEquals } from './hash.js';
export type { HashKey } from './hash.js';
export { AuditChain, ChainIntegrityError, ChainWriteError, verifyCheckpoint } from './chain.js';
export type { AuditChainOptions } from './chain.js';
export { ChainVerifier, parseCheckpoint, verifyRecords, verifyRecordsAsync } from './verify.js';
export type { SegmentStart, VerifyOptions, VerifyResult } from './verify.js';
export { MemoryStore } from './stores/memory.js';
export { JsonlStore } from './stores/jsonl.js';
export type { JsonlStoreOptions } from './stores/jsonl.js';
export { UnreadableRecord } from './stores/store.js';
export type { AuditStore } from './stores/store.js';
export { foldDecisions } from './view.js';
export type { FoldedEntry } from './view.js';
export { FORMAT_VERSION } from './types.js';
export type {
  AuditRecord,
  EntryRecord,
  DecisionRecord,
  Checkpoint,
  ToolCallData,
  Issue,
  IssueKind,
} from './types.js';
