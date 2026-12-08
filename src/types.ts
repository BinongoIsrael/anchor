export type Severity = 'error' | 'warn';

export interface Term {
  name: string;
  definition: string;
  avoid: string[];
  paths: string[];
  source: string;
}

export interface Decision {
  id: string;
  title: string;
  status: string;
  summary: string;
  paths: string[];
  source: string;
}

export interface Invariant {
  name: string;
  paths: string[];
  forbid: string[];
  require: string[];
  severity: Severity;
  reason: string;
  source: string;
}

export interface AnchorIndex {
  terms: Term[];
  decisions: Decision[];
  invariants: Invariant[];
}

export interface DriftIssue {
  kind: 'avoided-term' | 'forbidden-pattern' | 'missing-required-pattern' | 'stale-scope';
  severity: Severity;
  file: string;
  line?: number;
  rule: string;
  message: string;
  source: string;
}

export type SetupState = 'uninitialized' | 'starter' | 'configured';

export interface BootstrapHint {
  status: Exclude<SetupState, 'configured'>;
  message: string;
  nextSteps: string[];
}

export interface AnchorSetupAssessment {
  status: SetupState;
  needsBootstrap: boolean;
  hint?: BootstrapHint;
}

export interface DirectorySummary {
  path: string;
  fileCount: number;
}

export interface SynonymOccurrence {
  word: string;
  count: number;
  sampleFiles: string[];
}

export interface SynonymCluster {
  family: string;
  matches: SynonymOccurrence[];
  suggestedQuestion: string;
}

export interface InvariantSuggestion {
  name: string;
  paths: string[];
  forbid: string[];
  require?: string[];
  severity: Severity;
  reason: string;
  evidenceCount: number;
  sampleFiles: string[];
}

export interface DecisionPrompt {
  title: string;
  signal: string;
  question: string;
}

export interface DiscoverOptions {
  maxFiles?: number;
  maxBytesPerFile?: number;
}

export interface DiscoveryReport {
  scannedFiles: number;
  truncated: boolean;
  setup: AnchorSetupAssessment;
  topDirectories: DirectorySummary[];
  synonymClusters: SynonymCluster[];
  invariantSuggestions: InvariantSuggestion[];
  decisionPrompts: DecisionPrompt[];
}
