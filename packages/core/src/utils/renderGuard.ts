import { isDiagnosticsEnabled, warnOnce } from "./diagnostics";

export interface RenderFrequencyGuardOptions {
  /** 同帧双绘判定阈值（ms）：两次顶层 render 净间隔小于该值计为一次短间隔重绘。默认 4ms（兼容 120/144Hz）。 */
  gapThresholdMs?: number;
  /** 统计滚动窗口时长（ms）。默认 2000ms。 */
  windowMs?: number;
  /** 窗口内命中多少次短间隔重绘才告警，避免 resize / 字体就绪等偶发双绘误报。默认 15。 */
  minHits?: number;
  /** 时钟来源，测试可注入虚拟时钟。 */
  now?: () => number;
}

export interface RenderFrequencyGuard {
  onRenderStart(patch: boolean, depth: number): void;
  onRenderEnd(depth: number): void;
  reset(): void;
}

function defaultNow(): number {
  if (typeof performance !== "undefined" && typeof performance.now === "function") {
    return performance.now();
  }
  return Date.now();
}

/**
 * 开发期渲染频次守卫：识别同步嵌套重入绘制与高频同帧双渲染。
 *
 * - 只在 `isDiagnosticsEnabled()` 为 true 时工作，生产构建仅一次布尔判断。
 * - 不注册任何 rAF，不调用任何 GL API，无额外堆分配（固定环形/滑动计数）。
 */
export function createRenderFrequencyGuard(
  owner: object,
  options: RenderFrequencyGuardOptions = {},
): RenderFrequencyGuard {
  const gapThresholdMs = options.gapThresholdMs ?? 4;
  const windowMs = options.windowMs ?? 2000;
  const minHits = options.minHits ?? 15;
  const now = options.now ?? defaultNow;

  let lastRenderEndAt = -Infinity;
  let windowStartAt = -Infinity;
  let hitsInWindow = 0;
  let minGapInWindow = Infinity;

  return {
    onRenderStart(patch: boolean, depth: number): void {
      if (!isDiagnosticsEnabled()) return;
      const api = patch ? "patchRender" : "render";

      if (depth > 1) {
        warnOnce(
          owner,
          "W_NESTED_RENDER",
          api,
          `在 ${api}() 执行栈内发生同步嵌套重入（depth=${depth}）`,
          "不要在 tick 或事件回调里同步调用 render()/patchRender()，改为标脏并由单帧入口统一绘制",
        );
        return;
      }

      const startAt = now();
      const gap = startAt - lastRenderEndAt;
      if (gap >= 0 && gap < gapThresholdMs) {
        if (startAt - windowStartAt > windowMs) {
          windowStartAt = startAt;
          hitsInWindow = 0;
          minGapInWindow = Infinity;
        }
        hitsInWindow++;
        if (gap < minGapInWindow) minGapInWindow = gap;

        if (hitsInWindow >= minHits) {
          warnOnce(
            owner,
            "W_DOUBLE_RENDER",
            api,
            `检测到高频同帧重复渲染（${windowMs}ms 内 ${hitsInWindow} 次间隔 < ${gapThresholdMs}ms，最小间隔 ${minGapInWindow.toFixed(1)}ms）`,
            "与外部引擎连续主循环共存时，应只由主循环帧尾统一调用 patchRender()，并跳过页面侧的 requestRender()/scheduleRender()",
          );
        }
      } else if (startAt - windowStartAt > windowMs) {
        windowStartAt = -Infinity;
        hitsInWindow = 0;
        minGapInWindow = Infinity;
      }
    },

    onRenderEnd(depth: number): void {
      if (depth !== 1 || !isDiagnosticsEnabled()) return;
      lastRenderEndAt = now();
    },

    reset(): void {
      lastRenderEndAt = -Infinity;
      windowStartAt = -Infinity;
      hitsInWindow = 0;
      minGapInWindow = Infinity;
    },
  };
}
