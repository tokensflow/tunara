import { useRendererBenchmark } from "../useRendererBenchmark";
import { useTerminalBenchmark } from "../useTerminalBenchmark";

/** Mounts every GUI benchmark harness. Loaded only when VITE_TUNARA_BENCHMARK is set. */
export function useBenchmarks(ready: boolean): void {
  useTerminalBenchmark(ready);
  useRendererBenchmark(ready);
}
