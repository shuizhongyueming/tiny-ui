import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetDiagnosticsForTest, setDiagnosticsEnabled } from "../../src/utils/diagnostics";
import { createRenderFrequencyGuard } from "../../src/utils/renderGuard";

describe("createRenderFrequencyGuard", () => {
  let warnings: string[];
  let clock: number;

  beforeEach(() => {
    warnings = [];
    clock = 1000;
    resetDiagnosticsForTest();
    setDiagnosticsEnabled(true);
    vi.spyOn(console, "warn").mockImplementation((msg: string) => {
      warnings.push(msg);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function stepRender(
    guard: ReturnType<typeof createRenderFrequencyGuard>,
    patch: boolean,
    durationMs = 1,
  ) {
    guard.onRenderStart(patch, 1);
    clock += durationMs;
    guard.onRenderEnd(1);
  }

  it("正常 60Hz / 120Hz / 144Hz 连续渲染不会误报", () => {
    for (const frameInterval of [16.67, 8.33, 6.94]) {
      const guard = createRenderFrequencyGuard({ name: "TinyUI" }, { now: () => clock });
      for (let i = 0; i < 60; i++) {
        stepRender(guard, true, 1.5);
        clock += frameInterval - 1.5;
      }
    }
    expect(warnings).toHaveLength(0);
  });

  it("偶发短间隔双绘（如 resize / 字体就绪，低于阈值次数）不会误报", () => {
    const guard = createRenderFrequencyGuard({ name: "TinyUI" }, { now: () => clock });
    for (let i = 0; i < 5; i++) {
      stepRender(guard, true, 1);
      clock += 0.5;
      stepRender(guard, true, 1);
      clock += 16;
    }
    expect(warnings).toHaveLength(0);
  });

  it("2 秒内高频出现同帧双渲染（>=15 次 <4ms）触发一次 W_DOUBLE_RENDER 告警", () => {
    const guard = createRenderFrequencyGuard({ name: "TinyUI" }, { now: () => clock });
    for (let i = 0; i < 30; i++) {
      // 主循环 patchRender 结束 0.5ms 后，页面 scheduleRender 又在同一拍 patchRender 一次
      stepRender(guard, true, 2);
      clock += 0.5;
      stepRender(guard, true, 2);
      clock += 12;
    }
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(".patchRender:");
    expect(warnings[0]).toContain("同帧重复渲染");
    expect(warnings[0]).toContain("0.5ms");
  });

  it("滚动窗口过期后重新计数，分散的偶发双绘不会累积误报", () => {
    const guard = createRenderFrequencyGuard({ name: "TinyUI" }, { now: () => clock });
    for (let burst = 0; burst < 3; burst++) {
      for (let i = 0; i < 10; i++) {
        stepRender(guard, true, 1);
        clock += 0.5;
        stepRender(guard, true, 1);
        clock += 14;
      }
      // 间隔超过 2000ms 窗口
      clock += 2500;
    }
    expect(warnings).toHaveLength(0);
  });

  it("同步嵌套重入（depth > 1）立即触发一次 W_NESTED_RENDER 告警", () => {
    const guard = createRenderFrequencyGuard({ name: "TinyUI" }, { now: () => clock });
    guard.onRenderStart(true, 1);
    guard.onRenderStart(true, 2);
    guard.onRenderEnd(2);
    guard.onRenderStart(true, 2);
    guard.onRenderEnd(2);
    guard.onRenderEnd(1);

    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(".patchRender:");
    expect(warnings[0]).toContain("同步嵌套重入");
  });

  it("诊断开关关闭（生产模式）时完全静默", () => {
    setDiagnosticsEnabled(false);
    const guard = createRenderFrequencyGuard({ name: "TinyUI" }, { now: () => clock });
    guard.onRenderStart(true, 1);
    guard.onRenderStart(true, 2);
    guard.onRenderEnd(2);
    guard.onRenderEnd(1);
    for (let i = 0; i < 30; i++) {
      stepRender(guard, true, 1);
      clock += 0.2;
    }
    expect(warnings).toHaveLength(0);
  });
});
