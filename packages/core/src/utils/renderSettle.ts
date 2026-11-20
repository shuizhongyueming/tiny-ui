/**
 * 手动渲染后补齐有限帧。
 *
 * 某些宿主（已在 vivo 快游戏验证）在停止写入 WebGL 画布后会继续交替呈现
 * 多个旧缓冲。只写一帧时，旧画面仍会在后续合成中回来；连续写满交换链后
 * 才稳定。这里只负责调度，不执行任何业务 tick，也不修改场景树。
 */
export interface ManualRenderSettleOptions {
  /** 每次补绘只重画当前已完成场景，不能再次触发 request()。 */
  draw: () => void;
  requestFrame: (callback: () => void) => unknown;
  cancelFrame?: (id: unknown) => void;
  onError?: (error: unknown) => void;
}

export interface ManualRenderSettle {
  /** 开始一组补绘；已有未完成组时替换预算，不叠加 RAF。 */
  request(frames: number): void;
  cancel(): void;
}

export function createManualRenderSettle(options: ManualRenderSettleOptions): ManualRenderSettle {
  let remaining = 0;
  let frameId: unknown = null;
  let generation = 0;

  const cancelPending = () => {
    if (frameId === null) return;
    const id = frameId;
    frameId = null;
    options.cancelFrame?.(id);
  };

  const schedule = () => {
    const token = generation;
    frameId = options.requestFrame(() => run(token));
  };

  const stop = () => {
    remaining = 0;
    generation += 1;
    cancelPending();
  };

  const run = (token: number) => {
    frameId = null;
    if (remaining <= 0) return;
    if (token !== generation) {
      // 旧组刚被新请求替换：丢弃本次绘制，但继续为当前组排帧。
      schedule();
      return;
    }

    remaining -= 1;
    try {
      options.draw();
    } catch (error) {
      stop();
      (options.onError ?? ((reason) => console.error("[TinyUI] Manual render settle failed:", reason)))(error);
      return;
    }

    if (remaining > 0 && token === generation) schedule();
  };

  return {
    request(frames: number) {
      const count = Number.isFinite(frames) ? Math.floor(frames) : 0;
      if (count <= 0) return;
      remaining = count;
      generation += 1;
      if (frameId === null) schedule();
    },
    cancel: stop,
  };
}
