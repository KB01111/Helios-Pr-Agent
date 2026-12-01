export interface AgentProgress {
  turn: number;
  maxTurns: number;
  toolCalls: number;
  compactions?: number;
  phase: "model" | "tool" | "investigating" | "compacting" | "finalizing";
  activity: string;
}
