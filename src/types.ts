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
