/**
 * 手动渲染后补齐有限帧。
 *
 * 某些宿主（已在 vivo 快游戏验证）在停止写入 WebGL 画布后会继续交替呈现
 * 多个旧缓冲。只写一帧时，旧画面仍会在后续合成中回来；连续写满交换链后
 * 才稳定。这里只负责调度，不执行任何业务 tick，也不修改场景树。
 *
 * 每次 request 都重新计时。只有完整让出一个没有任何手动渲染的宿主帧后才
 * 开始补画，所以滚动、拖动和过渡动画不会被放大成双倍绘制。
 */
export interface ManualRenderSettleOptions {
  /** 每次补绘只重画当前已完成场景，不能再次触发 request()。 */
  draw: () => void;
  requestFrame: (callback: () => void) => unknown;
  cancelFrame?: (id: unknown) => void;
  onError?: (error: unknown) => void;
  /**
   * 是否先让出一个完全空闲的宿主帧。默认 true。
   * 最后一帧快照模式传 false：新 render 会通过 generation 阻止旧快照绘制，
   * 下一宿主帧即可重放最新快照，避免 vivo 在多等的一帧里重新呈现旧画面。
   */
  waitForIdle?: boolean;
}

export interface ManualRenderSettle {
  /** 画面已更新；从下一个空闲宿主帧开始补画指定帧数。 */
  request(frames: number): void;
  cancel(): void;
}

export function createManualRenderSettle(options: ManualRenderSettleOptions): ManualRenderSettle {
  const waitForIdle = options.waitForIdle !== false;
  let remaining = 0;
  let frameId: unknown = null;
  let frameToken: number | null = null;
  let generation = 0;
  let armed = false;

  const cancelPending = () => {
    if (frameId === null) return;
    const id = frameId;
    frameId = null;
    frameToken = null;
    options.cancelFrame?.(id);
  };

  const schedule = () => {
    const token = generation;
    frameToken = token;
    frameId = options.requestFrame(() => run(token));
  };

  const stop = () => {
    remaining = 0;
    armed = false;
    generation += 1;
    cancelPending();
  };

  const run = (token: number) => {
    // 宿主可能仍执行已取消的旧回调。旧回调不得清除新链的句柄，
    // 也不能替新链续排；只有当前 pending 回调才能推进调度器。
    if (token !== frameToken) return;
    frameId = null;
    frameToken = null;
    if (remaining <= 0) return;
    if (token !== generation) {
      // 旧组刚被新请求替换：丢弃本次绘制，但继续为当前组排帧。
      armed = false;
      schedule();
      return;
    }

    // 先让出一个宿主帧，确认手动渲染真的停止，再开始补画。
    if (waitForIdle && !armed) {
      armed = true;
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
      armed = false;
      generation += 1;
      if (!waitForIdle) {
        // 快照模式：必须取消旧回调并以最新 generation 重新排到下一宿主帧。
        // 否则若旧回调是在当前帧前半段排入下一帧的（带旧 token），下一帧无新
        // render 时会因 token !== generation 跳过补绘，留出空帧触发旧缓冲回闪。
        cancelPending();
        schedule();
      } else if (frameId === null) {
        schedule();
      }
    },
    cancel: stop,
  };
}
